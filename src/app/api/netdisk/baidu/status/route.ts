import { NextResponse } from 'next/server';
import { guardRequest } from '@/lib/api-guard';
import { baiduStatus } from '@/lib/netdisk-baidu';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** 网盘授权状态：是否填了应用凭据、是否已授权、授权账号与到期时间（不含密钥明文） */
export async function GET(req: Request) {
  const guarded = guardRequest(req);
  if (guarded) return guarded;
  return NextResponse.json(await baiduStatus());
}
