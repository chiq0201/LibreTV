import { NextResponse } from 'next/server';
import { guardRequest, jsonError } from '@/lib/api-guard';
import { baiduStatus, clearBaiduCredentials, saveBaiduCredentials } from '@/lib/netdisk-baidu';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * 保存开放平台应用的 API Key / Secret Key。
 * 换应用会让旧令牌失效，因此保存时会一并清掉授权，需要重新走一次设备码授权。
 */
export async function POST(req: Request) {
  const guarded = guardRequest(req);
  if (guarded) return guarded;

  let body: { appKey?: unknown; appSecret?: unknown };
  try {
    body = (await req.json()) as typeof body;
  } catch {
    return jsonError('请求体不是合法 JSON', 400);
  }
  const appKey = typeof body.appKey === 'string' ? body.appKey.trim() : '';
  const appSecret = typeof body.appSecret === 'string' ? body.appSecret.trim() : '';
  if (!appKey || !appSecret) return jsonError('API Key 与 Secret Key 都不能为空', 400);
  if (appKey.length > 128 || appSecret.length > 256) return jsonError('凭据长度异常', 400);

  await saveBaiduCredentials(appKey, appSecret);
  return NextResponse.json(await baiduStatus());
}

/** 清除全部网盘配置（含令牌） */
export async function DELETE(req: Request) {
  const guarded = guardRequest(req);
  if (guarded) return guarded;
  await clearBaiduCredentials();
  return NextResponse.json(await baiduStatus());
}
