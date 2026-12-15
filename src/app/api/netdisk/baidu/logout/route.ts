import { NextResponse } from 'next/server';
import { guardRequest } from '@/lib/api-guard';
import { baiduStatus, clearBaiduAuthorization } from '@/lib/netdisk-baidu';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** 退出授权（保留 API Key / Secret，可再次授权） */
export async function POST(req: Request) {
  const guarded = guardRequest(req);
  if (guarded) return guarded;
  await clearBaiduAuthorization();
  return NextResponse.json(await baiduStatus());
}
