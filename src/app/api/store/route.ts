import { NextResponse } from 'next/server';
import fs from 'node:fs/promises';
import path from 'node:path';
import { guardRequest, jsonError } from '@/lib/api-guard';

/**
 * 跨设备同步（本地文件版）
 * ------------------------------------------------------------------
 * 把浏览器里的「设置快照 + 观看历史 + 播放进度 + 搜索记录」落到一个 JSON 文件，
 * 文件路径由设置在运行时指定（默认 <安装目录>/data/libretv-sync.json）。
 *
 * 合并策略（多设备同时写入时不会互相覆盖掉条目）：
 * - settings：按 key 打时间戳（settingsMeta），后写者胜；
 * - history：按 id（sourceKey_vodId）合并，timestamp 新者胜，最后按条数上限裁剪；
 * - progress：按 key 合并，updatedAt 新者胜；
 * - searchHistory：按 text 合并，timestamp 新者胜。
 *
 * 删除也要同步：纯并集合并会把「本机已删除的记录」在下次拉取时又合并回来，
 * 所以文件里额外保存两类墓碑（tombstone）：
 * - cleared：整个集合被清空的时间点，早于它的条目一律丢弃；
 * - deleted：单条删除的时间戳，条目时间 <= 删除时间时丢弃（重新看过的会因时间更新而保留）。
 *
 * 文件写入采用「临时文件 + rename」，避免网盘同步到半截文件。
 */

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const DEFAULT_MAX_HISTORY = 100;
const MAX_HISTORY_CEILING = 2000;
const TOMBSTONE_TTL = 90 * 24 * 3600 * 1000;

type Kind = 'history' | 'progress' | 'searchHistory';
const KINDS: Kind[] = ['history', 'progress', 'searchHistory'];

interface SyncConfig {
  enabled: boolean;
  filePath: string;
  maxHistory: number;
}

interface SyncData {
  name: string;
  schema: number;
  updatedAt: number;
  settings: { state: Record<string, unknown>; version?: number } | null;
  settingsMeta: Record<string, number>;
  history: Record<string, unknown>[];
  progress: Record<string, unknown>[];
  searchHistory: Record<string, unknown>[];
  deleted: Record<Kind, Record<string, number>>;
  cleared: Record<Kind, number>;
}

function configFile(): string {
  const custom = process.env.SYNC_CONFIG_FILE;
  return custom ? path.resolve(custom) : path.join(process.cwd(), 'data', 'sync-config.json');
}

function defaultDataFile(): string {
  const custom = process.env.SYNC_DATA_FILE;
  return custom
    ? path.resolve(custom)
    : path.join(process.cwd(), 'data', 'libretv-sync.json');
}

function clampHistory(n: unknown): number {
  const v = Math.floor(Number(n));
  if (!Number.isFinite(v) || v <= 0) return DEFAULT_MAX_HISTORY;
  return Math.min(v, MAX_HISTORY_CEILING);
}

/** 只接受绝对路径的 .json 文件，缺后缀自动补上 */
function normalizeDataPath(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  let p = raw.trim().replace(/^["']|["']$/g, '');
  if (!p) return null;
  if (p.startsWith('~')) p = path.join(process.env.HOME || process.env.USERPROFILE || '', p.slice(1));
  if (!path.isAbsolute(p)) return null;
  if (!/\.json$/i.test(p)) p += '.json';
  return path.normalize(p);
}

async function readJson<T>(file: string): Promise<T | null> {
  try {
    const text = await fs.readFile(file, 'utf8');
    if (!text.trim()) return null;
    return JSON.parse(text) as T;
  } catch {
    return null;
  }
}

async function writeJsonAtomic(file: string, value: unknown): Promise<void> {
  const dir = path.dirname(file);
  await fs.mkdir(dir, { recursive: true });
  const tmp = path.join(dir, `.${path.basename(file)}.${process.pid}.tmp`);
  await fs.writeFile(tmp, JSON.stringify(value, null, 2), 'utf8');
  await fs.rename(tmp, file);
}

async function readConfig(): Promise<SyncConfig> {
  const cfg = await readJson<Partial<SyncConfig>>(configFile());
  return {
    enabled: cfg?.enabled === true,
    filePath: normalizeDataPath(cfg?.filePath) ?? defaultDataFile(),
    maxHistory: clampHistory(cfg?.maxHistory),
  };
}

function emptyTombstones(): Record<Kind, Record<string, number>> {
  return { history: {}, progress: {}, searchHistory: {} };
}

function emptyCleared(): Record<Kind, number> {
  return { history: 0, progress: 0, searchHistory: 0 };
}

function emptyData(): SyncData {
  return {
    name: 'LibreTV-Sync',
    schema: 1,
    updatedAt: 0,
    settings: null,
    settingsMeta: {},
    history: [],
    progress: [],
    searchHistory: [],
    deleted: emptyTombstones(),
    cleared: emptyCleared(),
  };
}

function arr(v: unknown): Record<string, unknown>[] {
  return Array.isArray(v) ? (v.filter((x) => x && typeof x === 'object') as Record<string, unknown>[]) : [];
}

function num(v: unknown): number {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
}

function keyOf(kind: Kind, row: Record<string, unknown>): string {
  if (kind === 'history') return String(row.id ?? '');
  if (kind === 'progress') return String(row.key ?? '');
  return String(row.text ?? '');
}

function tsOf(kind: Kind, row: Record<string, unknown>): number {
  if (kind === 'history') return num(row.timestamp);
  if (kind === 'progress') return num(row.updatedAt);
  return num(row.timestamp);
}

/**
 * 所有集合共用同一个上限（来自设置里的「保留观看记录条数」，默认 100）：
 * 观看历史、播放进度、搜索记录、以及每类删除墓碑都用这个数，避免文件无限增长。
 * 进度是按「集」存的，所以一部 60 集的剧会占 60 条；超出上限时按最后更新时间丢更早的。
 */
function limitOf(_kind: Kind, maxHistory: number): number {
  return maxHistory;
}

/** 统一读取在某个集合上的行 */
function rowsOf(data: SyncData, kind: Kind): Record<string, unknown>[] {
  if (kind === 'history') return data.history ?? [];
  if (kind === 'progress') return data.progress ?? [];
  return data.searchHistory ?? [];
}

function setRows(data: SyncData, kind: Kind, rows: Record<string, unknown>[]): void {
  if (kind === 'history') data.history = rows;
  else if (kind === 'progress') data.progress = rows;
  else data.searchHistory = rows;
}

/** 合并墓碑：取并集中时间更晚的那一个 */
function mergeTombstones(base: SyncData, incoming: Partial<SyncData>): void {
  if (!base.deleted) base.deleted = emptyTombstones();
  if (!base.cleared) base.cleared = emptyCleared();
  const inDeleted = (incoming.deleted ?? {}) as Partial<Record<Kind, Record<string, number>>>;
  const inCleared = (incoming.cleared ?? {}) as Partial<Record<Kind, number>>;
  for (const kind of KINDS) {
    const target = (base.deleted[kind] ??= {});
    for (const [key, ts] of Object.entries(inDeleted[kind] ?? {})) {
      const v = num(ts);
      if (v > num(target[key])) target[key] = v;
    }
    base.cleared[kind] = Math.max(num(base.cleared[kind]), num(inCleared[kind]));
  }
}

/** 丢弃被清空或单条删除掉的记录 */
function applyTombstones(data: SyncData, kind: Kind, rows: Record<string, unknown>[]): Record<string, unknown>[] {
  const cleared = num(data.cleared?.[kind]);
  const deleted = data.deleted?.[kind] ?? {};
  return rows.filter((row) => {
    const ts = tsOf(kind, row);
    if (cleared > 0 && ts <= cleared) return false;
    const del = num(deleted[keyOf(kind, row)]);
    return !(del > 0 && ts <= del);
  });
}

/** 按业务主键合并：主键相同取时间戳更新的一条，最后按时间倒序裁剪条数 */
function mergeRows(
  base: Record<string, unknown>[],
  incoming: Record<string, unknown>[],
  kind: Kind,
  limit: number
): Record<string, unknown>[] {
  const map = new Map<string, Record<string, unknown>>();
  for (const row of [...base, ...incoming]) {
    const key = keyOf(kind, row);
    if (!key) continue;
    const prev = map.get(key);
    if (!prev || tsOf(kind, row) >= tsOf(kind, prev)) map.set(key, row);
  }
  const rows = [...map.values()].sort((a, b) => tsOf(kind, b) - tsOf(kind, a));
  return limit > 0 ? rows.slice(0, limit) : rows;
}

/** 墓碑同样受统一上限约束：每类最多留 limit 条，且只留 90 天内 */
function pruneTombstones(data: SyncData, limit: number): void {
  const cutoff = Date.now() - TOMBSTONE_TTL;
  const cap = limit > 0 ? limit : DEFAULT_MAX_HISTORY;
  for (const kind of KINDS) {
    const map = data.deleted?.[kind] ?? {};
    const entries = Object.entries(map)
      .filter(([, ts]) => num(ts) >= cutoff)
      .sort((a, b) => num(b[1]) - num(a[1]))
      .slice(0, cap);
    data.deleted[kind] = Object.fromEntries(entries);
  }
}

function mergeSettings(
  base: SyncData,
  incomingSettings: SyncData['settings'],
  incomingMeta: Record<string, number>
): void {
  if (!incomingSettings || typeof incomingSettings.state !== 'object') return;
  const state: Record<string, unknown> = { ...(base.settings?.state ?? {}) };
  const meta: Record<string, number> = { ...(base.settingsMeta ?? {}) };
  for (const [key, value] of Object.entries(incomingSettings.state)) {
    const stamp = num(incomingMeta?.[key]);
    if (stamp >= num(meta[key])) {
      state[key] = value;
      meta[key] = stamp;
    }
  }
  base.settingsMeta = meta;
  base.settings = { state, version: incomingSettings.version ?? base.settings?.version };
}

/** 串行化同进程内的读写，避免并发请求交错覆盖 */
let queue: Promise<unknown> = Promise.resolve();
function serialize<T>(task: () => Promise<T>): Promise<T> {
  const run = queue.then(task, task);
  queue = run.catch(() => undefined);
  return run;
}

async function statusPayload(cfg: SyncConfig) {
  const stat = await fs.stat(cfg.filePath).catch(() => null);
  const data = stat ? await readJson<SyncData>(cfg.filePath) : null;
  const effective = data ?? emptyData();
  return {
    enabled: cfg.enabled,
    filePath: cfg.filePath,
    defaultFilePath: defaultDataFile(),
    maxHistory: cfg.maxHistory,
    exists: !!stat,
    sizeBytes: stat?.size ?? 0,
    updatedAt: effective.updatedAt || 0,
    counts: {
      settings: effective.settings ? Object.keys(effective.settings.state ?? {}).length : 0,
      history: effective.history?.length ?? 0,
      progress: effective.progress?.length ?? 0,
      searchHistory: effective.searchHistory?.length ?? 0,
    },
  };
}

export async function GET(req: Request) {
  const denied = guardRequest(req);
  if (denied) return denied;
  const cfg = await readConfig();
  const url = new URL(req.url);
  const payload = await statusPayload(cfg);
  if (url.searchParams.get('full') === '1' && cfg.enabled) {
    const data = (await readJson<SyncData>(cfg.filePath)) ?? emptyData();
    return NextResponse.json({ ...payload, data });
  }
  return NextResponse.json(payload);
}

export async function POST(req: Request) {
  const denied = guardRequest(req);
  if (denied) return denied;

  let body: Record<string, unknown>;
  try {
    body = (await req.json()) as Record<string, unknown>;
  } catch {
    return jsonError('请求体不是合法 JSON', 400);
  }
  const action = String(body.action ?? '');

  if (action === 'config') {
    const filePath = normalizeDataPath(body.filePath);
    if (!filePath) return jsonError('请填写绝对路径的 .json 文件（例如 D:\\BaiduSyncdisk\\LibreTV\\libretv-sync.json）', 400);
    const cfg: SyncConfig = {
      enabled: body.enabled !== false,
      filePath,
      maxHistory: clampHistory(body.maxHistory),
    };
    return serialize(async () => {
      // 首次保存时把空文件建出来，避免换路径后看起来「没生效」
      if (cfg.enabled && !(await fs.stat(cfg.filePath).catch(() => null))) {
        const data = emptyData();
        data.updatedAt = Date.now();
        await writeJsonAtomic(cfg.filePath, data);
      }
      await writeJsonAtomic(configFile(), cfg);
      return NextResponse.json(await statusPayload(cfg));
    });
  }

  if (action === 'save') {
    return serialize(async () => {
      const cfg = await readConfig();
      if (!cfg.enabled) return jsonError('跨设备同步未启用', 403);
      const data = (await readJson<SyncData>(cfg.filePath)) ?? emptyData();
      data.deleted = { ...emptyTombstones(), ...(data.deleted ?? {}) };
      data.cleared = { ...emptyCleared(), ...(data.cleared ?? {}) };
      const incoming = (body.data ?? {}) as Partial<SyncData>;

      // 顺序很关键：先合并墓碑，再按墓碑过滤存量，最后合并来件
      mergeTombstones(data, incoming);
      mergeSettings(data, (incoming.settings ?? null) as SyncData['settings'], (incoming.settingsMeta ?? {}) as Record<string, number>);

      for (const kind of KINDS) {
        const base = applyTombstones(data, kind, rowsOf(data, kind));
        const fresh = applyTombstones(data, kind, arr((incoming as Record<string, unknown>)[kind]));
        setRows(data, kind, mergeRows(base, fresh, kind, limitOf(kind, cfg.maxHistory)));
      }

      pruneTombstones(data, cfg.maxHistory);
      data.name = 'LibreTV-Sync';
      data.schema = 1;
      data.updatedAt = Date.now();

      await writeJsonAtomic(cfg.filePath, data);
      const payload = await statusPayload(cfg);
      return NextResponse.json({
        ...payload,
        data: {
          settings: data.settings,
          settingsMeta: data.settingsMeta,
          deleted: data.deleted,
          cleared: data.cleared,
          historyCount: data.history.length,
          progressCount: data.progress.length,
        },
      });
    });
  }

  if (action === 'trim') {
    return serialize(async () => {
      const cfg = await readConfig();
      const data = (await readJson<SyncData>(cfg.filePath)) ?? emptyData();
      data.deleted = { ...emptyTombstones(), ...(data.deleted ?? {}) };
      data.cleared = { ...emptyCleared(), ...(data.cleared ?? {}) };
      for (const kind of KINDS) {
        const rows = applyTombstones(data, kind, rowsOf(data, kind));
        setRows(data, kind, mergeRows(rows, [], kind, limitOf(kind, cfg.maxHistory)));
      }
      data.updatedAt = Date.now();
      pruneTombstones(data, cfg.maxHistory);
      await writeJsonAtomic(cfg.filePath, data);
      return NextResponse.json(await statusPayload(cfg));
    });
  }

  return jsonError('未知操作', 400);
}