import { NextResponse } from 'next/server';
import { guardRequest, jsonError } from '@/lib/api-guard';
import { searchBaiduVideos } from '@/lib/netdisk-baidu';
import { getCache, setCache } from '@/lib/fetch-utils';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** 同关键词的结果缓存 60 秒：首页搜索每敲一次不必都打到百度 */
const CACHE_TTL_MS = 60_000;

/** 按片名搜索网盘里的视频文件（全盘递归，只要片名/路径/体积，不含海报） */
export async function GET(req: Request) {
  const guarded = guardRequest(req);
  if (guarded) return guarded;

  const requestUrl = new URL(req.url);
  const keyword = (requestUrl.searchParams.get('wd') || '').trim();
  if (!keyword) return jsonError('缺少搜索关键词', 400);
  if (keyword.length > 100) return jsonError('关键词过长', 400);

  const cacheKey = `netdisk-baidu:search:${keyword}`;
  const cached = getCache<{ items: unknown[] }>(cacheKey);
  if (cached) return NextResponse.json({ ...cached, cached: true });

  try {
    const items = await searchBaiduVideos(keyword);
    const payload = { keyword, items };
    setCache(cacheKey, payload, CACHE_TTL_MS);
    return NextResponse.json(payload);
  } catch (err) {
    // 未授权时前端要区分「没配置」和「搜索无结果」，所以带上可读原因
    return NextResponse.json(
      { keyword, items: [], error: err instanceof Error ? err.message : '网盘搜索失败' },
      { status: 502 }
    );
  }
}
