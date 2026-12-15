import { guardRequest, jsonError } from '@/lib/api-guard';
import { openBaiduStream } from '@/lib/netdisk-baidu';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * 网盘播放代理：浏览器无法自定义 `User-Agent: pan.baidu.com`，直链只能由服务端代取。
 * 透传 Range 与 206 状态，播放器才能拖动进度条；同时透传 Content-Type / Content-Length。
 */
export async function GET(req: Request) {
  const guarded = guardRequest(req);
  if (guarded) return guarded;

  const requestUrl = new URL(req.url);
  const fsId = (requestUrl.searchParams.get('fsId') || '').trim();
  if (!/^\d+$/.test(fsId)) return jsonError('无效的文件 id', 400);

  let upstream: Response;
  try {
    upstream = await openBaiduStream(req, fsId);
  } catch (err) {
    return jsonError(err instanceof Error ? err.message : '网盘播放失败', 502);
  }

  if (!upstream.ok && upstream.status !== 206) {
    return jsonError(`百度直链返回 HTTP ${upstream.status}`, 502);
  }

  const headers = new Headers();
  for (const key of ['content-type', 'content-length', 'content-range', 'accept-ranges', 'last-modified', 'etag']) {
    const value = upstream.headers.get(key);
    if (value) headers.set(key, value);
  }
  if (!headers.has('content-type')) headers.set('content-type', 'video/mp4');
  headers.set('cache-control', 'no-store');

  return new Response(upstream.body, { status: upstream.status, headers });
}
