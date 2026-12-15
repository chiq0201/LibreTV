'use client';

import { useQuery } from '@tanstack/react-query';
import { api } from '@/lib/client-api';

/**
 * 搜索结果里的「网盘资源」区块：只列片名、网盘路径与体积，不做海报。
 *
 * 与聚合搜索互不影响：网盘没授权/搜索失败时只是这一块给一句提示，
 * 不打断 CMS 源的搜索结果渲染（复用同一个 React Query 缓存与请求控制器）。
 */
export function NetdiskResults({ keyword }: { keyword: string }) {
  const statusQuery = useQuery({
    queryKey: ['netdisk-baidu-status'],
    queryFn: ({ signal }) => api.netdiskStatus(signal),
    staleTime: 60_000,
  });
  const authorized = statusQuery.data?.authorized === true;

  const searchQuery = useQuery({
    queryKey: ['netdisk-search', keyword],
    queryFn: ({ signal }) => api.searchNetdisk(keyword, signal),
    enabled: authorized && Boolean(keyword),
    staleTime: 60_000,
    retry: false,
  });

  // 每次授权状态未知时先什么都不显示，避免闪一下「未授权」
  if (!statusQuery.data) return null;

  if (!authorized) {
    return (
      <section aria-label="网盘资源" className="mb-10">
        <h2 className="text-sm text-muted mb-2">网盘资源</h2>
        <div className="text-xs text-faint bg-chip rounded-lg px-3 py-2">
          还没授权百度网盘，
          <a href="/netdisk" className="text-accent hover:underline">
            去设置里填应用凭据并授权
          </a>
          后，这里会同时列出你自己网盘里的影片。
        </div>
      </section>
    );
  }

  const items = searchQuery.data?.items ?? [];
  const error = searchQuery.error instanceof Error ? searchQuery.error.message : '';

  return (
    <section aria-label="网盘资源" className="mb-10">
      <h2 className="text-sm text-muted mb-2">
        网盘资源
        <span className="text-faint">
          {searchQuery.isFetching
            ? '（搜索中…）'
            : searchQuery.data
              ? `（百度网盘 ${items.length} 个文件）`
              : ''}
        </span>
        <a href="/netdisk" className="ml-2 text-xs text-faint hover:text-accent">
          管理
        </a>
      </h2>

      {error ? (
        <div className="text-xs text-warning bg-chip rounded-lg px-3 py-2">网盘搜索失败：{error}</div>
      ) : searchQuery.isLoading ? (
        <div className="text-xs text-faint bg-chip rounded-lg px-3 py-2">正在搜索网盘…</div>
      ) : items.length === 0 ? (
        <div className="text-xs text-faint bg-chip rounded-lg px-3 py-2">网盘里没有匹配的视频文件</div>
      ) : (
        <ul className="divide-y divide-line rounded-lg border border-line overflow-hidden">
          {items.slice(0, 30).map((item) => (
            <li key={item.fsId} className="flex items-center justify-between gap-3 px-3 py-2 bg-chip/40">
              <span className="min-w-0">
                <span className="block truncate text-sm">{item.name}</span>
                <span className="block truncate text-xs text-faint">{item.path}</span>
              </span>
              <span className="shrink-0 flex items-center gap-3 text-xs text-faint">
                {item.sizeLabel}
                <a
                  className="text-accent hover:underline"
                  href={`/api/netdisk/baidu/stream?fsId=${item.fsId}`}
                  target="_blank"
                  rel="noreferrer"
                >
                  播放
                </a>
              </span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
