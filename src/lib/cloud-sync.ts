'use client';

import { db, getHistoryLimit, type HistoryEntry, type ProgressEntry, type SearchHistoryEntry } from './db';
import { PERSIST_KEY } from './persist-storage';

/**
 * 跨设备同步客户端
 * ------------------------------------------------------------------
 * 服务端把数据落成一个 JSON 文件（见 app/api/store/route.ts），本模块负责：
 * 1. 启动时把文件内容合并进本地：设置按 key 的时间戳、历史/进度/搜索按条目时间戳，新的胜；
 * 2. 之后每 20 秒比对一次本地快照，有变化就整体推给服务端（服务端再按同样规则合并一次）；
 * 3. 页面隐藏/关闭时再补推一次，避免最后几秒的进度丢失；
 * 4. 本机删除/清空记录时立刻推送「墓碑」，否则下次拉取会把删掉的条目又合并回来。
 *
 * 不做实时双向推送：个人自用场景下 20 秒延迟足够，也避免多设备互相触发刷新。
 */

const STAMP_KEY = 'libretv-sync-stamps';
const BASE_KEY = 'libretv-sync-base';
const LAST_PUSH_KEY = 'libretv-sync-lastpush';
const PULL_FLAG = 'libretv-sync-pulled-at';
const RELOAD_FLAG = 'libretv-sync-reloaded';
const TOMB_KEY = 'libretv-sync-tomb';
const PUSH_INTERVAL = 20_000;

type Kind = 'history' | 'progress' | 'searchHistory';
const KINDS: Kind[] = ['history', 'progress', 'searchHistory'];

/** 墓碑：cleared=整表清空时间点；deleted=单条删除时间戳 */
interface Tombstones {
  cleared: Record<Kind, number>;
  deleted: Record<Kind, Record<string, number>>;
}

export interface SyncCounts {
  settings: number;
  history: number;
  progress: number;
  searchHistory: number;
}

export interface SyncStatus {
  enabled: boolean;
  filePath: string;
  defaultFilePath: string;
  maxHistory: number;
  exists: boolean;
  sizeBytes: number;
  updatedAt: number;
  counts: SyncCounts;
}

export interface SyncSettingsSnapshot {
  state: Record<string, unknown>;
  version?: number;
}

export interface SyncPayload {
  settings: SyncSettingsSnapshot | null;
  settingsMeta: Record<string, number>;
  history: HistoryEntry[];
  progress: ProgressEntry[];
  searchHistory: SearchHistoryEntry[];
  deleted?: Partial<Record<Kind, Record<string, number>>>;
  cleared?: Partial<Record<Kind, number>>;
}

export interface SyncStatusWithData extends SyncStatus {
  data?: SyncPayload;
}

function readJson<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch {
    return fallback;
  }
}

function writeJson(key: string, value: unknown): void {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    /* 配额不足时忽略：本地仍可用，只是少了时间戳基线 */
  }
}

function emptyTomb(): Tombstones {
  return { cleared: { history: 0, progress: 0, searchHistory: 0 }, deleted: { history: {}, progress: {}, searchHistory: {} } };
}

function readTomb(): Tombstones {
  const t = readJson<Partial<Tombstones>>(TOMB_KEY, {});
  const out = emptyTomb();
  for (const kind of KINDS) {
    out.cleared[kind] = Number(t.cleared?.[kind] ?? 0);
    out.deleted[kind] = { ...(t.deleted?.[kind] ?? {}) };
  }
  return out;
}

function writeTomb(t: Tombstones): void {
  // 墓碑也受同一个上限约束：每类最多留 N 条（N = 设置里的保留条数），且只留 90 天内，
  // 否则反复删除会让文件里的墓碑无限增长。
  const limit = Math.max(1, getHistoryLimit());
  const cutoff = Date.now() - 90 * 24 * 3600 * 1000;
  for (const kind of KINDS) {
    const entries = Object.entries(t.deleted[kind] ?? {})
      .filter(([, ts]) => Number(ts) >= cutoff)
      .sort((a, b) => Number(b[1]) - Number(a[1]))
      .slice(0, limit);
    t.deleted[kind] = Object.fromEntries(entries);
  }
  writeJson(TOMB_KEY, t);
}

/** 本地墓碑判定：条目是不是已经被删掉 */
function isKilled(t: Tombstones, kind: Kind, key: string, ts: number): boolean {
  const cleared = t.cleared[kind] ?? 0;
  if (cleared > 0 && ts <= cleared) return true;
  const del = Number(t.deleted[kind]?.[key] ?? 0);
  return del > 0 && ts <= del;
}

async function request<T>(query = '', init?: RequestInit): Promise<T | null> {
  try {
    const res = await fetch(`/api/store${query}`, {
      cache: 'no-store',
      keepalive: true,
      ...init,
    });
    if (!res.ok) return null;
    return (await res.json()) as T;
  } catch {
    return null;
  }
}

export async function getSyncStatus(): Promise<SyncStatus | null> {
  return request<SyncStatus>('');
}

export async function saveSyncConfig(patch: {
  enabled?: boolean;
  filePath?: string;
  maxHistory?: number;
}): Promise<SyncStatus | null> {
  return request<SyncStatus>('', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ action: 'config', ...patch }),
  });
}

function localSettings(): SyncSettingsSnapshot | null {
  try {
    const raw = localStorage.getItem(PERSIST_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as SyncSettingsSnapshot;
    return parsed && typeof parsed.state === 'object' ? parsed : null;
  } catch {
    return null;
  }
}

function writeLocalSettings(snapshot: SyncSettingsSnapshot): void {
  try {
    localStorage.setItem(PERSIST_KEY, JSON.stringify(snapshot));
  } catch {
    /* 忽略 */
  }
}

async function collectLocal(): Promise<{
  settings: SyncSettingsSnapshot | null;
  history: HistoryEntry[];
  progress: ProgressEntry[];
  searchHistory: SearchHistoryEntry[];
}> {
  const settings = localSettings();
  const [history, progress, searchHistory] = await Promise.all([
    db.history.toArray().catch(() => [] as HistoryEntry[]),
    db.progress.toArray().catch(() => [] as ProgressEntry[]),
    db.searchHistory.toArray().catch(() => [] as SearchHistoryEntry[]),
  ]);
  const limit = getHistoryLimit();
  history.sort((a, b) => b.timestamp - a.timestamp);
  progress.sort((a, b) => b.updatedAt - a.updatedAt);
  searchHistory.sort((a, b) => b.timestamp - a.timestamp);
  return {
    settings,
    // 三类记录共用一个上限（设置里的「保留观看记录条数」），超出按时间丢更早的
    history: history.slice(0, limit),
    progress: progress.slice(0, limit),
    searchHistory: searchHistory.slice(0, limit),
  };
}

function fingerprint(payload: Awaited<ReturnType<typeof collectLocal>>): string {
  return JSON.stringify({
    s: payload.settings?.state ?? null,
    h: payload.history.map((h) => `${h.id}@${h.timestamp}@${Math.round(h.playbackPosition)}`),
    p: payload.progress.map((p) => `${p.key}@${p.updatedAt}`),
    q: payload.searchHistory.map((s) => `${s.text}@${s.timestamp}`),
    t: readTomb(),
  });
}

/** 把远端墓碑应用到本地：被清空/被删除的条目要从本机也抹掉 */
async function applyRemoteTombstones(data: SyncPayload): Promise<void> {
  const tomb = readTomb();

  // 1. 整表清空
  for (const kind of KINDS) {
    const cleared = Number(data.cleared?.[kind] ?? 0);
    if (cleared > (tomb.cleared[kind] ?? 0)) {
      if (kind === 'history') {
        const rows = await db.history.toArray().catch(() => [] as HistoryEntry[]);
        const dead = rows.filter((r) => r.timestamp <= cleared).map((r) => r.id);
        if (dead.length) await db.history.bulkDelete(dead).catch(() => undefined);
      } else if (kind === 'progress') {
        const rows = await db.progress.toArray().catch(() => [] as ProgressEntry[]);
        const dead = rows.filter((r) => r.updatedAt <= cleared).map((r) => r.key);
        if (dead.length) await db.progress.bulkDelete(dead).catch(() => undefined);
      } else {
        const rows = await db.searchHistory.toArray().catch(() => [] as SearchHistoryEntry[]);
        const dead = rows.filter((r) => r.timestamp <= cleared).map((r) => r.text);
        if (dead.length) await db.searchHistory.bulkDelete(dead).catch(() => undefined);
      }
      tomb.cleared[kind] = cleared;
    }
  }

  // 2. 单条删除
  for (const kind of KINDS) {
    const entries = Object.entries(data.deleted?.[kind] ?? {});
    for (const [key, rawTs] of entries) {
      const ts = Number(rawTs ?? 0);
      if (!(ts > Number(tomb.deleted[kind][key] ?? 0))) continue;
      tomb.deleted[kind][key] = ts;
      if (kind === 'history') {
        const row = await db.history.get(key).catch(() => undefined);
        if (row && row.timestamp <= ts) await db.history.delete(key).catch(() => undefined);
      } else if (kind === 'progress') {
        const row = await db.progress.get(key).catch(() => undefined);
        if (row && row.updatedAt <= ts) await db.progress.delete(key).catch(() => undefined);
      } else {
        const row = await db.searchHistory.get(key).catch(() => undefined);
        if (row && row.timestamp <= ts) await db.searchHistory.delete(key).catch(() => undefined);
      }
    }
  }

  writeTomb(tomb);
}

/** 把远端历史/进度/搜索合并进 IndexedDB：同一条目取时间戳更新的，且跳过本机已删的 */
async function mergeLocalDb(data: SyncPayload): Promise<number> {
  const tomb = readTomb();
  let changed = 0;

  const remoteHistory = (Array.isArray(data.history) ? data.history : []).filter(
    (r) => r?.id && !isKilled(tomb, 'history', r.id, r.timestamp ?? 0)
  );
  if (remoteHistory.length) {
    const local = await db.history.toArray().catch(() => [] as HistoryEntry[]);
    const map = new Map(local.map((h) => [h.id, h]));
    const puts: HistoryEntry[] = [];
    for (const row of remoteHistory) {
      const cur = map.get(row.id);
      if (!cur || (row.timestamp ?? 0) > (cur.timestamp ?? 0)) puts.push({ ...(cur ?? {}), ...row } as HistoryEntry);
    }
    if (puts.length) {
      await db.history.bulkPut(puts).catch(() => undefined);
      changed += puts.length;
    }
  }

  const remoteProgress = (Array.isArray(data.progress) ? data.progress : []).filter(
    (r) => r?.key && !isKilled(tomb, 'progress', r.key, r.updatedAt ?? 0)
  );
  if (remoteProgress.length) {
    const local = await db.progress.toArray().catch(() => [] as ProgressEntry[]);
    const map = new Map(local.map((p) => [p.key, p]));
    const puts: ProgressEntry[] = [];
    for (const row of remoteProgress) {
      const cur = map.get(row.key);
      if (!cur || (row.updatedAt ?? 0) > (cur.updatedAt ?? 0)) puts.push({ ...(cur ?? {}), ...row } as ProgressEntry);
    }
    if (puts.length) {
      await db.progress.bulkPut(puts).catch(() => undefined);
      changed += puts.length;
    }
  }

  const remoteSearch = (Array.isArray(data.searchHistory) ? data.searchHistory : []).filter(
    (r) => r?.text && !isKilled(tomb, 'searchHistory', r.text, r.timestamp ?? 0)
  );
  if (remoteSearch.length) {
    const local = await db.searchHistory.toArray().catch(() => [] as SearchHistoryEntry[]);
    const map = new Map(local.map((s) => [s.text, s]));
    const puts: SearchHistoryEntry[] = [];
    for (const row of remoteSearch) {
      const cur = map.get(row.text);
      if (!cur || (row.timestamp ?? 0) > (cur.timestamp ?? 0)) puts.push({ ...(cur ?? {}), ...row } as SearchHistoryEntry);
    }
    if (puts.length) {
      await db.searchHistory.bulkPut(puts).catch(() => undefined);
      changed += puts.length;
    }
  }

  // 拉下来后按本机上限裁剪一次（三类记录共用同一个上限，多设备上限不同时以本机为准）
  const limit = getHistoryLimit();
  const count = await db.history.count().catch(() => 0);
  if (count > limit) {
    const oldest = await db.history.orderBy('timestamp').limit(count - limit).toArray();
    await db.history.bulkDelete(oldest.map((o) => o.id)).catch(() => undefined);
  }
  const progressCount = await db.progress.count().catch(() => 0);
  if (progressCount > limit) {
    const oldest = await db.progress.orderBy('updatedAt').limit(progressCount - limit).toArray();
    await db.progress.bulkDelete(oldest.map((o) => o.key)).catch(() => undefined);
  }
  const searchCount = await db.searchHistory.count().catch(() => 0);
  if (searchCount > limit) {
    const oldest = await db.searchHistory.orderBy('timestamp').limit(searchCount - limit).toArray();
    await db.searchHistory.bulkDelete(oldest.map((o) => o.text)).catch(() => undefined);
  }
  return changed;
}

/** 合并远端设置：key 级时间戳比较，远端新才覆盖本地 */
function mergeLocalSettings(data: SyncPayload): boolean {
  if (!data.settings || typeof data.settings.state !== 'object') return false;
  const local = localSettings();
  const stamps = readJson<Record<string, number>>(STAMP_KEY, {});
  const state: Record<string, unknown> = { ...(local?.state ?? {}) };
  let changed = false;
  for (const [key, value] of Object.entries(data.settings.state)) {
    const remoteStamp = Number(data.settingsMeta?.[key] ?? 0);
    const localStamp = Number(stamps[key] ?? 0);
    if (remoteStamp > localStamp) {
      if (JSON.stringify(state[key]) !== JSON.stringify(value)) changed = true;
      state[key] = value;
      stamps[key] = remoteStamp;
    }
  }
  if (changed || !local) {
    writeLocalSettings({ state, version: data.settings.version ?? local?.version });
  }
  writeJson(STAMP_KEY, stamps);
  // 基线同步为合并后的状态：下一次推送只给真正变化过的字段打新时间戳
  writeJson(BASE_KEY, state);
  return changed || !local;
}

/** 拉取并合并；设置变化时调用方应刷新页面 */
export async function pullRemote(): Promise<{ applied: boolean; settingsChanged: boolean; counts?: SyncCounts }> {
  const res = await request<SyncStatusWithData>('?full=1');
  if (!res?.enabled) return { applied: false, settingsChanged: false };
  const data: SyncPayload = res.data ?? {
    settings: null,
    settingsMeta: {},
    history: [],
    progress: [],
    searchHistory: [],
  };
  // 先按墓碑清理，再合并新条目
  await applyRemoteTombstones(data);
  const settingsChanged = mergeLocalSettings(data);
  const rows = await mergeLocalDb(data);
  try {
    sessionStorage.setItem(PULL_FLAG, String(Date.now()));
  } catch {
    /* 忽略 */
  }
  return { applied: rows > 0 || settingsChanged, settingsChanged, counts: res.counts };
}

/** 推送本机状态（含墓碑）；auto=true 时无变化直接跳过 */
export async function pushRemote(auto = false): Promise<{ pushed: boolean; counts?: SyncCounts }> {
  if (!localSettings()) return { pushed: false };
  const payload = await collectLocal();
  const fp = fingerprint(payload);
  if (auto && localStorage.getItem(LAST_PUSH_KEY) === fp) return { pushed: false };

  const base = readJson<Record<string, unknown>>(BASE_KEY, {});
  const stamps = readJson<Record<string, number>>(STAMP_KEY, {});
  const now = Date.now();
  const state = payload.settings?.state ?? {};
  for (const key of new Set([...Object.keys(base), ...Object.keys(state)])) {
    if (JSON.stringify(base[key]) !== JSON.stringify(state[key])) stamps[key] = now;
  }
  const tomb = readTomb();

  const res = await request<SyncStatusWithData>('', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      action: 'save',
      data: {
        settings: payload.settings,
        settingsMeta: stamps,
        history: payload.history,
        progress: payload.progress,
        searchHistory: payload.searchHistory,
        deleted: tomb.deleted,
        cleared: tomb.cleared,
      },
    }),
  });
  if (!res) return { pushed: false };

  writeJson(STAMP_KEY, stamps);
  writeJson(BASE_KEY, state);
  try {
    localStorage.setItem(LAST_PUSH_KEY, fp);
  } catch {
    /* 忽略 */
  }
  return { pushed: true, counts: res.counts };
}

/**
 * 处理来自 db.ts 的本地删除事件（清空历史、删单条、清空搜索、撤销清空）。
 * 立即推送，不等 20 秒的定时器，避免用户刚清空就刷新页面又被合并回来。
 */
type SyncChangeDetail =
  | { type: 'clear'; kinds: Kind[] }
  | { type: 'delete'; kind: Kind; key: string }
  | { type: 'restore'; kind: Kind };

function handleLocalChange(detail: SyncChangeDetail): void {
  const tomb = readTomb();
  const now = Date.now();
  if (detail.type === 'clear') {
    for (const kind of detail.kinds) {
      tomb.cleared[kind] = now;
      tomb.deleted[kind] = {};
    }
  } else if (detail.type === 'delete') {
    tomb.deleted[detail.kind][detail.key] = now;
  } else {
    // 撤销清空：本地恢复的条目标记不再被清空墓碑挡住
    tomb.cleared[detail.kind] = 0;
    tomb.deleted[detail.kind] = {};
  }
  writeTomb(tomb);
  void pushRemote(false);
}

function maybeReload(): void {
  try {
    if (sessionStorage.getItem(RELOAD_FLAG)) return;
    sessionStorage.setItem(RELOAD_FLAG, '1');
  } catch {
    return;
  }
  window.location.reload();
}

let started = false;
let listenerBound = false;

/** 登录前 /api/store 会返回 401：重试几次，登录后无需手动刷新即可接上 */
async function waitStatus(): Promise<SyncStatus | null> {
  for (let i = 0; i < 6; i++) {
    const s = await getSyncStatus();
    if (s) return s;
    await new Promise((r) => setTimeout(r, 4000));
  }
  return null;
}

/**
 * 在 Providers 挂载、zustand rehydrate 之后调用一次。
 * 首次进入本会话时先拉取合并；设置被远端改写时刷新一次页面让全站生效。
 */
export async function startCloudSync(): Promise<void> {
  // 删除/清空的即时同步通道先挂上：即使此刻还没登录或还没启用同步，
  // 墓碑也要先落到 localStorage，避免这段时间里清空的记录在下次拉取时被合并回来。
  if (!listenerBound) {
    listenerBound = true;
    window.addEventListener('libretv-sync-change', (event) => {
      const detail = (event as CustomEvent<SyncChangeDetail>).detail;
      if (detail && typeof detail === 'object') handleLocalChange(detail);
    });
  }

  if (started) return;
  started = true;

  const status = await waitStatus();
  if (!status?.enabled) {
    started = false;
    return;
  }

  let pulledAt = 0;
  try {
    pulledAt = Number(sessionStorage.getItem(PULL_FLAG) ?? 0);
  } catch {
    /* 忽略 */
  }
  // 同一标签页 60 秒内不重复拉取（刷新页面时避免来回拉）
  if (Date.now() - pulledAt > 60_000) {
    const result = await pullRemote();
    if (result.settingsChanged) {
      maybeReload();
      return;
    }
    // 合并完把结果回推一次，让文件里也带上本机的独有条目
    await pushRemote(false);
  }

  window.setInterval(() => {
    void pushRemote(true);
  }, PUSH_INTERVAL);

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') void pushRemote(true);
  });
  window.addEventListener('pagehide', () => {
    void pushRemote(true);
  });
}