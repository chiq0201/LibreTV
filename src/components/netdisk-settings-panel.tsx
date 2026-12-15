'use client';

import { useQuery } from '@tanstack/react-query';
import { api } from '@/lib/client-api';
import { Icon } from './icon';

/** 令牌到期时间：只展示到分钟，够用且不啰嗦 */
function formatExpiry(ts?: number): string {
  if (!ts) return '未知';
  const d = new Date(ts);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/**
 * 设置 → 源管理 → 网盘：只做状态展示与入口跳转。
 * 授权是有状态的多次交互（设备码要轮询、失败要重试），放在独立页面 /netdisk 里比塞进抽屉更好用，
 * 因此这里给一张状态卡 + 一个跳转按钮。
 */
export function NetdiskSettingsPanel() {
  const statusQuery = useQuery({
    queryKey: ['netdisk-baidu-status'],
    queryFn: ({ signal }) => api.netdiskStatus(signal),
    staleTime: 10_000,
  });
  const status = statusQuery.data;
  const state = !status ? 'loading' : !status.hasCredentials ? 'unconfigured' : status.authorized ? 'authorized' : 'need-auth';

  return (
    <div className="space-y-4">
      <section className="space-y-2">
        <h3 className="text-sm font-medium">百度网盘</h3>
        <p className="text-xs text-faint leading-relaxed">
          授权后可让搜索结果同时列出你自己网盘里的影片文件（只显示片名、路径与体积）。
          采用设备码授权：在百度页面输入一次 8 位用户码即可，不需要公网回调地址。
        </p>
      </section>

      <section className="rounded-lg bg-card p-3 space-y-2">
        <div className="flex items-center justify-between text-sm">
          <span>当前状态</span>
          <span className="text-xs">
            {state === 'loading' && <span className="text-faint">读取中…</span>}
            {state === 'unconfigured' && <span className="text-faint">未配置应用凭据</span>}
            {state === 'need-auth' && <span className="text-warning">已填凭据，未授权</span>}
            {state === 'authorized' && <span className="text-accent">已授权</span>}
          </span>
        </div>
        {status?.appKeyMasked && (
          <div className="flex items-center justify-between text-xs text-faint">
            <span>API Key</span>
            <span className="font-mono">{status.appKeyMasked}</span>
          </div>
        )}
        {status?.authorized && (
          <>
            {status.userName && (
              <div className="flex items-center justify-between text-xs text-faint">
                <span>授权账号</span>
                <span>{status.userName}</span>
              </div>
            )}
            <div className="flex items-center justify-between text-xs text-faint">
              <span>令牌到期</span>
              <span>{formatExpiry(status.expiresAt)}</span>
            </div>
          </>
        )}
      </section>

      <a className="btn-primary btn-sm inline-flex items-center gap-1.5" href="/netdisk" target="_blank" rel="noreferrer">
        <Icon name="link" className="w-4 h-4" />
        {state === 'authorized' ? '打开网盘设置页' : '去配置 / 授权'}
      </a>

      <p className="text-xs text-faint leading-relaxed">
        配置与令牌保存在安装目录的 <code>data/netdisk-baidu.json</code>，只在本机生效；
        想彻底断开就在设置页里点「退出授权」或「清除全部配置」。
      </p>
    </div>
  );
}
