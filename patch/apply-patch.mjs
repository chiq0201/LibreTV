#!/usr/bin/env node
/**
 * LibreTV 本地补丁：让播放页/详情页显示采集站的真实分集名（如「20261121第1期」），
 * 并把剧集列表改成垂直排列。适用于 LibreTV v2.24.x 源码树。
 *
 * 用法：node apply-patch.mjs <LibreTV 源码目录>
 * 幂等：已经打过的改动会被跳过，可重复执行。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = process.argv[2];
if (!root) {
  console.error('用法: node apply-patch.mjs <LibreTV 源码目录>');
  process.exit(1);
}

const patches = [
  {
    name: 'types.ts 增加 episodeTitles 字段',
    file: 'src/lib/types.ts',
    from: `export interface VideoDetail {
  episodes: string[];
  videoInfo: VideoInfo;
}`,
    to: `export interface VideoDetail {
  episodes: string[];
  /** 与 episodes 一一对应的分集名称，采集站未提供时为 undefined */
  episodeTitles?: string[];
  videoInfo: VideoInfo;
}`,
  },
  {
    name: 'cms-parser.ts 保留分集名称',
    file: 'src/lib/cms-parser.ts',
    from: `export function extractEpisodesFromPlayUrl(playUrl: string): string[] {
  if (!playUrl) return [];
  const groups = playUrl
    .split('$$$')
    .map((group) =>
      group
        .split('#')
        .map((ep) => {
          const parts = ep.split('$');
          return parts.length > 1 ? parts[1] : '';
        })
        .filter((url) => url.startsWith('http://') || url.startsWith('https://'))
    )
    .filter((eps) => eps.length > 0);
  if (groups.length === 0) return [];
  return groups.find((eps) => eps.some((url) => url.includes('.m3u8'))) ?? groups[0];
}`,
    to: `export interface EpisodeEntry {
  url: string;
  /** 采集站给的分集名，如「20261121第1期」，未提供时为 undefined */
  title?: string;
}

/** 提取分集地址与名称，线路选择规则与旧版一致（优先含 .m3u8 的线路） */
export function extractEpisodeEntries(playUrl: string): EpisodeEntry[] {
  if (!playUrl) return [];
  const groups: EpisodeEntry[][] = playUrl
    .split('$$$')
    .map((group) =>
      group
        .split('#')
        .map((ep) => {
          const parts = ep.split('$');
          const url = parts.length > 1 ? parts[1] : '';
          const title = (parts[0] ?? '').trim();
          return { url, title: title || undefined };
        })
        .filter((e) => e.url.startsWith('http://') || e.url.startsWith('https://'))
    )
    .filter((eps) => eps.length > 0);
  if (groups.length === 0) return [];
  return groups.find((eps) => eps.some((e) => e.url.includes('.m3u8'))) ?? groups[0];
}

export function extractEpisodesFromPlayUrl(playUrl: string): string[] {
  return extractEpisodeEntries(playUrl).map((e) => e.url);
}`,
  },
  {
    name: 'cms-parser.ts 详情返回 episodeTitles',
    file: 'src/lib/cms-parser.ts',
    from: `  const vod = d.list[0];
  let episodes = extractEpisodesFromPlayUrl(String(vod.vod_play_url ?? ''));
  if (episodes.length === 0) {
    episodes = extractM3u8FromText(String(vod.vod_content ?? ''));
  }
  return {
    episodes,`,
    to: `  const vod = d.list[0];
  const entries = extractEpisodeEntries(String(vod.vod_play_url ?? ''));
  let episodes = entries.map((e) => e.url);
  let episodeTitles: string[] = entries.map((e) => e.title ?? '');
  if (episodes.length === 0) {
    episodes = extractM3u8FromText(String(vod.vod_content ?? ''));
    episodeTitles = [];
  }
  return {
    episodes,
    ...(episodeTitles.some(Boolean) ? { episodeTitles } : {}),`,
  },
  {
    name: 'detail-modal.tsx 垂直排列 + 显示完整名称',
    file: 'src/components/detail-modal.tsx',
    from: `                  <div className="grid grid-cols-4 sm:grid-cols-5 md:grid-cols-7 gap-2 max-h-[40vh] overflow-y-auto scrollbar-thin pr-1">
                    {episodes.map((_, i) => {
                      const realIndex = reversed ? detail.episodes.length - 1 - i : i;
                      return (
                        <button
                          key={realIndex}
                          className="btn-ghost btn-sm !px-1 text-center"
                          onClick={() => play(realIndex)}
                        >
                          {realIndex + 1}
                        </button>
                      );
                    })}
                  </div>`,
    to: `                  <div className="flex flex-col gap-1.5 max-h-[40vh] overflow-y-auto scrollbar-thin pr-1">
                    {episodes.map((_, i) => {
                      const realIndex = reversed ? detail.episodes.length - 1 - i : i;
                      const label = detail.episodeTitles?.[realIndex] || \`第 \${realIndex + 1} 集\`;
                      return (
                        <button
                          key={realIndex}
                          className="btn-ghost btn-sm !px-3 w-full justify-start text-left whitespace-normal break-words leading-snug"
                          onClick={() => play(realIndex)}
                          title={label}
                        >
                          {label}
                        </button>
                      );
                    })}
                  </div>`,
  },
  {
    name: 'watch/page.tsx 读取 episodeTitles',
    file: 'src/app/watch/page.tsx',
    from: `  const episodes = useMemo(() => detailQuery.data?.episodes ?? [], [detailQuery.data]);`,
    to: `  const episodes = useMemo(() => detailQuery.data?.episodes ?? [], [detailQuery.data]);
  const episodeTitles = useMemo(() => detailQuery.data?.episodeTitles ?? [], [detailQuery.data]);`,
  },
  {
    name: 'watch/page.tsx 剧集列表垂直排列',
    file: 'src/app/watch/page.tsx',
    from: `              <div className="grid grid-cols-6 sm:grid-cols-8 lg:grid-cols-4 gap-1.5 max-h-[65vh] overflow-y-auto scrollbar-thin pr-1">
                {orderedEpisodes.map((realIndex) => (
                  <EpisodeButton
                    key={realIndex}
                    index={realIndex}
                    active={realIndex === currentIndex}
                    onClick={() => goEpisode(realIndex)}
                  />
                ))}
              </div>`,
    to: `              <div className="flex flex-col gap-1 max-h-[65vh] overflow-y-auto scrollbar-thin pr-1">
                {orderedEpisodes.map((realIndex) => (
                  <EpisodeButton
                    key={realIndex}
                    index={realIndex}
                    label={episodeTitles[realIndex]}
                    active={realIndex === currentIndex}
                    onClick={() => goEpisode(realIndex)}
                  />
                ))}
              </div>`,
  },
  {
    name: 'watch/page.tsx 集数按钮显示名称',
    file: 'src/app/watch/page.tsx',
    from: `function EpisodeButton({ index, active, onClick }: { index: number; active: boolean; onClick: () => void }) {
  const ref = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (active) ref.current?.scrollIntoView({ block: 'nearest' });
  }, [active]);

  return (
    <button
      ref={ref}
      className={cn('btn btn-sm !px-1', active ? 'episode-active' : 'btn-ghost')}
      onClick={onClick}
    >
      {index + 1}
    </button>
  );
}`,
    to: `function EpisodeButton({
  index,
  label,
  active,
  onClick,
}: {
  index: number;
  label?: string;
  active: boolean;
  onClick: () => void;
}) {
  const ref = useRef<HTMLButtonElement>(null);
  const text = label || \`第 \${index + 1} 集\`;

  useEffect(() => {
    if (active) ref.current?.scrollIntoView({ block: 'nearest' });
  }, [active]);

  return (
    <button
      ref={ref}
      className={cn(
        'btn btn-sm !px-3 w-full justify-start text-left whitespace-normal break-words leading-snug',
        active ? 'episode-active' : 'btn-ghost'
      )}
      onClick={onClick}
      title={text}
    >
      {text}
    </button>
  );
}`,
  },
  // —————————— 以下为「跨设备同步」补丁 ——————————
  {
    name: 'db.ts 历史条数上限改为可配置',
    file: 'src/lib/db.ts',
    from: `export const MAX_HISTORY = 100;`,
    to: `export const MAX_HISTORY = 100;

/**
 * 运行时可变的历史条数上限（设置里的「保留观看记录条数」，默认沿用 MAX_HISTORY）。
 * 放在 db 层是因为 upsertHistory 每次写入都要用；不能反向 import store（会成环）。
 */
let historyLimit = MAX_HISTORY;
export function setHistoryLimit(n: number): void {
  const v = Math.floor(Number(n));
  historyLimit = Number.isFinite(v) && v > 0 ? Math.min(v, 2000) : MAX_HISTORY;
}
export function getHistoryLimit(): number {
  return historyLimit;
}`,
  },
  {
    name: 'db.ts 淘汰旧记录改用运行时上限',
    file: 'src/lib/db.ts',
    from: `  const count = await db.history.count();
  if (count > MAX_HISTORY) {
    const oldest = await db.history.orderBy('timestamp').limit(count - MAX_HISTORY).toArray();`,
    to: `  const count = await db.history.count();
  if (count > historyLimit) {
    const oldest = await db.history.orderBy('timestamp').limit(count - historyLimit).toArray();`,
  },
  {
    name: 'store.ts 设置项新增 historyLimit',
    file: 'src/lib/store.ts',
    from: `  miniProgressBar: boolean;
  /** 跳过片段：按归一化剧名持久化，详见 lib/skip-marks.ts */`,
    to: `  miniProgressBar: boolean;
  /** 观看记录保留条数（默认 100，超出按最后观看时间淘汰；跨设备同步时随设置一起走） */
  historyLimit: number;
  /** 跳过片段：按归一化剧名持久化，详见 lib/skip-marks.ts */`,
  },
  {
    name: 'store.ts 默认值 historyLimit=100',
    file: 'src/lib/store.ts',
    from: `      miniProgressBar: true,`,
    to: `      miniProgressBar: true,
      historyLimit: 100,`,
  },
  {
    name: 'store.ts 持久化 historyLimit',
    file: 'src/lib/store.ts',
    from: `        miniProgressBar: s.miniProgressBar,`,
    to: `        miniProgressBar: s.miniProgressBar,
        historyLimit: s.historyLimit,`,
  },
  {
    name: 'db.ts 删除事件广播（供同步推送墓碑）',
    file: 'src/lib/db.ts',
    from: `export interface HistoryEntry {`,
    to: `/**
 * 本地数据被删除/清空时广播事件，供跨设备同步把「删除」也同步出去。
 * 同步文件只做并集合并，不广播删除的话，下次拉取会把刚删的记录又合并回来。
 * 用 window 事件而不是直接 import cloud-sync，是为了避免 db → cloud-sync → db 的循环依赖。
 */
function emitSyncChange(detail: Record<string, unknown>): void {
  try {
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('libretv-sync-change', { detail }));
    }
  } catch {
    /* 忽略 */
  }
}

export interface HistoryEntry {`,
  },
  {
    name: 'db.ts removeHistory 广播单条删除',
    file: 'src/lib/db.ts',
    from: `export async function removeHistory(sourceKey: string, vodId: string): Promise<void> {
  await db.history.delete(\`\${sourceKey}_\${vodId}\`);
}`,
    to: `export async function removeHistory(sourceKey: string, vodId: string): Promise<void> {
  await db.history.delete(\`\${sourceKey}_\${vodId}\`);
  emitSyncChange({ type: 'delete', kind: 'history', key: \`\${sourceKey}_\${vodId}\` });
}`,
  },
  {
    name: 'db.ts clearAllHistory 广播清空',
    file: 'src/lib/db.ts',
    from: `export async function clearAllHistory(): Promise<void> {
  // 一并清进度表：否则从历史重新打开时可能取到已清空的旧进度
  await Promise.all([db.history.clear(), db.progress.clear()]);
}`,
    to: `export async function clearAllHistory(): Promise<void> {
  // 一并清进度表：否则从历史重新打开时可能取到已清空的旧进度
  await Promise.all([db.history.clear(), db.progress.clear()]);
  emitSyncChange({ type: 'clear', kinds: ['history', 'progress'] });
}`,
  },
  {
    name: 'db.ts removeSearchHistory 广播单条删除',
    file: 'src/lib/db.ts',
    from: `export async function removeSearchHistory(text: string): Promise<void> {
  await db.searchHistory.delete(text);
}`,
    to: `export async function removeSearchHistory(text: string): Promise<void> {
  await db.searchHistory.delete(text);
  emitSyncChange({ type: 'delete', kind: 'searchHistory', key: text });
}`,
  },
  {
    name: 'db.ts clearSearchHistory 广播清空',
    file: 'src/lib/db.ts',
    from: `export async function clearSearchHistory(): Promise<void> {
  await db.searchHistory.clear();
}`,
    to: `export async function clearSearchHistory(): Promise<void> {
  await db.searchHistory.clear();
  emitSyncChange({ type: 'clear', kinds: ['searchHistory'] });
}`,
  },
  {
    name: 'db.ts restoreSearchHistory 撤销后重打时间戳',
    file: 'src/lib/db.ts',
    from: `export async function restoreSearchHistory(entries: SearchHistoryEntry[]): Promise<void> {
  if (entries.length === 0) return;
  await db.searchHistory.bulkPut(entries);
}`,
    to: `export async function restoreSearchHistory(entries: SearchHistoryEntry[]): Promise<void> {
  if (entries.length === 0) return;
  // 撤销清空后重新打时间戳：同步侧用「条目时间 > 清空时间」判断是否该丢弃，
  // 沿用旧时间戳会让这些记录在下次拉取时被清空墓碑再次抹掉。相对顺序保持不变。
  const base = Date.now();
  const revived = entries.map((e, i) => ({ ...e, timestamp: base + i }));
  await db.searchHistory.bulkPut(revived);
  emitSyncChange({ type: 'restore', kind: 'searchHistory' });
}`,
  },
  {
    name: 'providers.tsx 引入同步引擎',
    file: 'src/components/providers.tsx',
    from: `import { applyEnvPresets } from '@/lib/subscription-sync';`,
    to: `import { applyEnvPresets } from '@/lib/subscription-sync';
import { startCloudSync } from '@/lib/cloud-sync';
import { setHistoryLimit } from '@/lib/db';`,
  },
  {
    name: 'providers.tsx 启动跨设备同步',
    file: 'src/components/providers.tsx',
    from: `        if (d) return applyEnvPresets(d);
      })
      .catch(() => {});`,
    to: `        if (d) return applyEnvPresets(d);
      })
      .then(() => {
        // 补丁：按设置里的条数上限裁剪观看记录，并启动跨设备文件同步
        setHistoryLimit(useAppStore.getState().historyLimit);
        void startCloudSync();
      })
      .catch(() => {});`,
  },
  {
    name: 'providers.tsx 跟随设置更新上限',
    file: 'src/components/providers.tsx',
    from: `      .catch(() => {});
  }, [queryClient]);`,
    to: `      .catch(() => {});

    // 补丁：设置里改「保留观看记录条数」后，本地裁剪阈值立即跟进
    return useAppStore.subscribe((s) => setHistoryLimit(s.historyLimit));
  }, [queryClient]);`,
  },
  {
    name: 'source-manager.tsx 引入同步面板',
    file: 'src/components/source-manager.tsx',
    from: `import { LiveSourceManager } from './live-source-manager';`,
    to: `import { LiveSourceManager } from './live-source-manager';
import { CloudSyncPanel } from './cloud-sync-panel';`,
  },
  {
    name: 'source-manager.tsx 新增 sync 标签类型',
    file: 'src/components/source-manager.tsx',
    from: `type SecondaryTab = 'vod' | 'live' | 'subs' | 'playback' | 'image' | 'home' | 'io';`,
    to: `type SecondaryTab = 'vod' | 'live' | 'subs' | 'playback' | 'image' | 'home' | 'io' | 'sync';`,
  },
  {
    name: 'source-manager.tsx 数据分组新增「跨设备同步」',
    file: 'src/components/source-manager.tsx',
    from: `  data: [{ id: 'io', label: '配置导入导出' }],`,
    to: `  data: [
    { id: 'io', label: '配置导入导出' },
    { id: 'sync', label: '跨设备同步' },
  ],`,
  },
  {
    name: 'source-manager.tsx 渲染同步面板',
    file: 'src/components/source-manager.tsx',
    from: `      {current === 'io' && <ConfigIoPanel />}`,
    to: `      {current === 'io' && <ConfigIoPanel />}
      {current === 'sync' && <CloudSyncPanel />}`,
  },
];

/** 整文件写入的新增模块（不存在替换锚点，直接覆盖安装） */
const extraFiles = [
  'src/app/api/store/route.ts',
  'src/lib/cloud-sync.ts',
  'src/components/cloud-sync-panel.tsx',
];

let applied = 0;
let skipped = 0;
let failed = 0;

for (const p of patches) {
  const abs = path.join(root, p.file);
  if (!fs.existsSync(abs)) {
    console.log(`[缺失] ${p.file} 不存在，跳过：${p.name}`);
    failed++;
    continue;
  }
  const text = fs.readFileSync(abs, 'utf8');
  if (text.includes(p.to)) {
    console.log(`[已打过] ${p.name}`);
    skipped++;
    continue;
  }
  if (!text.includes(p.from)) {
    console.log(`[不匹配] ${p.name} —— 源码可能已变，请人工核对 ${p.file}`);
    failed++;
    continue;
  }
  // 注意：必须用函数替换，否则 $$ / $' 会被当成 String.replace 的特殊模式
  fs.writeFileSync(abs, text.replace(p.from, () => p.to), 'utf8');
  console.log(`[完成] ${p.name}`);
  applied++;
}

// —— 新增模块：整文件覆盖（补丁自带的新文件，见 patch/files/） ——
const assetRoot = path.join(path.dirname(fileURLToPath(import.meta.url)), 'files');
for (const rel of extraFiles) {
  const src = path.join(assetRoot, rel);
  const dst = path.join(root, rel);
  if (!fs.existsSync(src)) {
    console.log(`[缺失] 补丁自带文件 ${rel}`);
    failed++;
    continue;
  }
  const incoming = fs.readFileSync(src, 'utf8');
  const same = fs.existsSync(dst) && fs.readFileSync(dst, 'utf8') === incoming;
  fs.mkdirSync(path.dirname(dst), { recursive: true });
  fs.writeFileSync(dst, incoming, 'utf8');
  console.log(`${same ? '[已存在]' : '[写入]'} ${rel}`);
  if (!same) applied++;
}

console.log(`\n汇总：应用 ${applied} 项，已存在 ${skipped} 项，失败 ${failed} 项`);
process.exit(failed > 0 ? 2 : 0);