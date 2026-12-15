'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Header } from '@/components/header';
import { SiteFooter } from '@/components/site-footer';
import { useToast } from '@/components/toast';
import { api, ApiError } from '@/lib/client-api';
import type { NetdiskResultItem, NetdiskStatusPayload } from '@/lib/netdisk';

const STATUS_KEY = ['netdisk-baidu-status'] as const;

/** 本地时间格式化（令牌到期时间展示成「2026-12-16 10:00」比时间戳好读） */
function formatExpiry(ts?: number): string {
  if (!ts) return '未知';
  const d = new Date(ts);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export default function NetdiskPage() {
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const statusQuery = useQuery({
    queryKey: STATUS_KEY,
    queryFn: ({ signal }) => api.netdiskStatus(signal),
    staleTime: 10_000,
  });
  const status = statusQuery.data;

  const [appKey, setAppKey] = useState('');
  const [appSecret, setAppSecret] = useState('');
  const [saving, setSaving] = useState(false);

  // 设备码授权：拿到 deviceCode 后按 interval 轮询，直到授权成功或过期
  const [device, setDevice] = useState<{
    deviceCode: string;
    userCode: string;
    verificationUrl: string;
    qrcodeUrl?: string;
    expiresIn: number;
    interval: number;
  } | null>(null);
  const [polling, setPolling] = useState(false);
  const pollTimer = useRef<ReturnType<typeof setInterval> | null>(null);

  const stopPolling = useCallback(() => {
    if (pollTimer.current) {
      clearInterval(pollTimer.current);
      pollTimer.current = null;
    }
    setPolling(false);
  }, []);

  useEffect(() => () => stopPolling(), [stopPolling]);

  const applyStatus = (next: NetdiskStatusPayload) => queryClient.setQueryData(STATUS_KEY, next);

  const saveCredentials = async () => {
    setSaving(true);
    try {
      applyStatus(await api.saveNetdiskCredentials(appKey, appSecret));
      setAppKey('');
      setAppSecret('');
      toast('已保存应用凭据，请继续完成授权', 'success');
    } catch (err) {
      toast(err instanceof ApiError ? err.message : '保存失败', 'warning');
    } finally {
      setSaving(false);
    }
  };

  const clearAll = async () => {
    try {
      applyStatus(await api.clearNetdiskCredentials());
      stopPolling();
      setDevice(null);
      toast('已清除网盘配置', 'info');
    } catch (err) {
      toast(err instanceof ApiError ? err.message : '清除失败', 'warning');
    }
  };

  const startAuthorize = async () => {
    try {
      const code = await api.netdiskDeviceCode();
      stopPolling();
      setDevice(code);
      setPolling(true);
      const startedAt = Date.now();
      pollTimer.current = setInterval(async () => {
        if (Date.now() - startedAt > code.expiresIn * 1000) {
          stopPolling();
          setDevice(null);
          toast('设备码已过期，请重新授权', 'warning');
          return;
        }
        try {
          const res = await api.netdiskDeviceToken(code.deviceCode);
          if (res.pending) return;
          stopPolling();
          setDevice(null);
          if (res.status) applyStatus(res.status);
          await queryClient.invalidateQueries({ queryKey: STATUS_KEY });
          toast('百度网盘授权成功', 'success');
        } catch (err) {
          stopPolling();
          setDevice(null);
          toast(err instanceof ApiError ? err.message : '授权失败', 'warning');
        }
      }, Math.max(code.interval, 3) * 1000);
    } catch (err) {
      setPolling(false);
      toast(err instanceof ApiError ? err.message : '申请设备码失败', 'warning');
    }
  };

  const logout = async () => {
    try {
      applyStatus(await api.netdiskLogout());
      toast('已退出百度网盘授权', 'info');
    } catch (err) {
      toast(err instanceof ApiError ? err.message : '退出失败', 'warning');
    }
  };

  // 页面内的测试搜索：验证授权链路是否真的能搜到文件
  const [testWord, setTestWord] = useState('');
  const [testItems, setTestItems] = useState<NetdiskResultItem[] | null>(null);
  const [testing, setTesting] = useState(false);
  const runTest = async () => {
    const wd = testWord.trim();
    if (!wd) {
      toast('请输入片名', 'info');
      return;
    }
    setTesting(true);
    try {
      const res = await api.searchNetdisk(wd);
      setTestItems(res.items);
    } catch (err) {
      setTestItems([]);
      toast(err instanceof ApiError ? err.message : '搜索失败', 'warning');
    } finally {
      setTesting(false);
    }
  };

  return (
    <div className="min-h-screen flex flex-col">
      <Header />
      <main className="flex-1 max-w-3xl w-full mx-auto px-4 py-6 space-y-5">
        <header>
          <h1 className="text-2xl font-bold">百度网盘</h1>
          <p className="mt-1 text-sm text-muted">
            授权后可让首页搜索同时列出网盘里的影片文件（只展示片名、路径与体积，点击用本机播放器直接播放）。
            配置保存在安装目录的 <code className="text-faint">data/netdisk-baidu.json</code>，不会上传到任何第三方。
          </p>
        </header>

        {/* ① 应用凭据 */}
        <section className="card p-4 space-y-3">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-medium">① 开放平台应用凭据</h2>
            <span className="text-xs text-faint">
              {status?.hasCredentials ? `已配置 ${status.appKeyMasked ?? ''}` : '未配置'}
            </span>
          </div>
          <p className="text-xs text-faint">
            在百度网盘开放平台创建应用后，把 API Key 与 Secret Key 填在这里（应用需勾选网盘 basic / netdisk 权限）。
            填写后浏览器不保存密钥，只在服务器端落盘。
          </p>
          <div className="grid gap-2 sm:grid-cols-2">
            <input
              className="rounded-lg border border-line bg-chip px-3 py-2 text-sm focus:outline-none focus:border-accent"
              placeholder="API Key"
              value={appKey}
              onChange={(e) => setAppKey(e.target.value)}
              autoComplete="off"
            />
            <input
              className="rounded-lg border border-line bg-chip px-3 py-2 text-sm focus:outline-none focus:border-accent"
              placeholder="Secret Key"
              type="password"
              value={appSecret}
              onChange={(e) => setAppSecret(e.target.value)}
              autoComplete="off"
            />
          </div>
          <div className="flex gap-2">
            <button className="btn-primary btn-sm" onClick={saveCredentials} disabled={saving || !appKey || !appSecret}>
              {saving ? '保存中…' : '保存凭据'}
            </button>
            <button className="btn-ghost btn-sm" onClick={clearAll} disabled={!status?.hasCredentials}>
              清除全部配置
            </button>
          </div>
        </section>

        {/* ② 授权 */}
        <section className="card p-4 space-y-3">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-medium">② 账号授权</h2>
            <span className="text-xs">
              {status?.authorized ? (
                <span className="text-accent">已授权{status.userName ? `：${status.userName}` : ''}</span>
              ) : (
                <span className="text-faint">未授权</span>
              )}
            </span>
          </div>

          {status?.authorized ? (
            <>
              <p className="text-xs text-faint">令牌到期时间：{formatExpiry(status.expiresAt)}（到期前会自动续期）</p>
              <button className="btn-ghost btn-sm" onClick={logout}>
                退出授权
              </button>
            </>
          ) : (
            <>
              <p className="text-xs text-faint">
                采用设备码授权：点下面按钮拿到一个 8 位用户码，在百度页面输入一次即可，不需要公网回调地址。
              </p>
              <button className="btn-primary btn-sm" onClick={startAuthorize} disabled={!status?.hasCredentials || polling}>
                {polling ? '等待授权中…' : '获取授权码'}
              </button>
              {device && (
                <div className="rounded-lg border border-line bg-chip p-3 space-y-2">
                  <p className="text-xs text-faint">在下面的网址输入用户码（二维码也可直接扫）：</p>
                  <p className="text-2xl font-mono tracking-[0.3em] text-content">{device.userCode}</p>
                  <div className="flex flex-wrap items-center gap-3 text-xs">
                    <a className="text-accent hover:underline" href={device.verificationUrl} target="_blank" rel="noreferrer">
                      {device.verificationUrl}
                    </a>
                    {device.qrcodeUrl && (
                      <a className="text-accent hover:underline" href={device.qrcodeUrl} target="_blank" rel="noreferrer">
                        扫码授权
                      </a>
                    )}
                  </div>
                  <p className="text-xs text-faint">
                    {polling ? `每 ${Math.max(device.interval, 3)} 秒自动检查一次，授权成功后本页会自动刷新状态。` : ''}
                  </p>
                </div>
              )}
            </>
          )}
        </section>

        {/* ③ 测试 */}
        <section className="card p-4 space-y-3">
          <h2 className="text-sm font-medium">③ 试搜一下</h2>
          <div className="flex gap-2">
            <input
              className="flex-1 rounded-lg border border-line bg-chip px-3 py-2 text-sm focus:outline-none focus:border-accent"
              placeholder="输入片名，例如：流浪地球"
              value={testWord}
              onChange={(e) => setTestWord(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && runTest()}
            />
            <button className="btn-primary btn-sm" onClick={runTest} disabled={testing || !status?.authorized}>
              {testing ? '搜索中…' : '搜索'}
            </button>
          </div>
          {testItems && (
            <ul className="divide-y divide-line text-sm">
              {testItems.length === 0 ? (
                <li className="py-2 text-faint">没有搜到视频文件（网盘搜索只覆盖你自己账号里的文件）</li>
              ) : (
                testItems.map((item) => (
                  <li key={item.fsId} className="py-2 flex items-center justify-between gap-3">
                    <span className="min-w-0">
                      <span className="block truncate">{item.name}</span>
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
                ))
              )}
            </ul>
          )}
        </section>
      </main>
      <SiteFooter />
    </div>
  );
}
