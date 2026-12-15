import { NextResponse } from 'next/server';
import { guardRequest, jsonError } from '@/lib/api-guard';
import { requestDeviceCode } from '@/lib/netdisk-baidu';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** 授权第一步：申请设备码，返回 user_code 与授权网址（用户手动输入一次即可） */
export async function POST(req: Request) {
  const guarded = guardRequest(req);
  if (guarded) return guarded;
  try {
    return NextResponse.json(await requestDeviceCode());
  } catch (err) {
    return jsonError(err instanceof Error ? err.message : '申请设备码失败', 502);
  }
}
