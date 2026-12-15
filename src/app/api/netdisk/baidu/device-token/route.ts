import { NextResponse } from 'next/server';
import { guardRequest, jsonError } from '@/lib/api-guard';
import { baiduStatus, exchangeDeviceCode } from '@/lib/netdisk-baidu';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * 授权第二步：用设备码换令牌。
 * 用户还没在百度页面确认时返回 `{ pending: true }`（前端继续轮询），拿到令牌后返回最新状态。
 */
export async function POST(req: Request) {
  const guarded = guardRequest(req);
  if (guarded) return guarded;

  let body: { deviceCode?: unknown };
  try {
    body = (await req.json()) as typeof body;
  } catch {
    return jsonError('请求体不是合法 JSON', 400);
  }
  const deviceCode = typeof body.deviceCode === 'string' ? body.deviceCode.trim() : '';
  if (!deviceCode) return jsonError('缺少设备码', 400);

  try {
    const result = await exchangeDeviceCode(deviceCode);
    if (result.pending) return NextResponse.json({ pending: true });
    return NextResponse.json({ pending: false, status: await baiduStatus() });
  } catch (err) {
    return jsonError(err instanceof Error ? err.message : '换取令牌失败', 502);
  }
}
