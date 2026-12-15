'use client';

import { useCallback, useEffect, useState } from 'react';
import { SectionTitle, ToggleRow } from './settings-shared';
import { useAppStore } from '@/lib/store';
import { useToast } from './toast';
import {
  getSyncStatus,
  pullRemote,
  pushRemote,
  saveSyncConfig,
  type SyncStatus,
} from '@/lib/cloud-sync';

/**
 * 跨设备同步面板：把一个 JSON 数据文件当作「同步盘」，
 * 多台设备指到同一个被百度云/OneDrive 同步的路径，即可共用配置与播放进度。
 * 数据文件的实际读写由服务端 /api/store 完成（浏览器无法直接写本地文件）。
 */
export function CloudSyncPanel() {
  const { toast } = useToast();
  const historyLimit = useAppStore((s) => s.historyLimit);
  const updateSettings = useAppStore((s) => s.updateSettings);

  const [status, setStatus] = useState<SyncStatus | null>(null);
  const [enabled, setEnabled] = useState(false);
  const [filePath, setFilePath] = useState('');
  const [limit, setLimit] = useState(historyLimit);
  const [busy, setBusy] = useState<'save' | 'push' | 'pull' | null>(null);

  const refresh = useCallback(async () => {
    const s = await getSyncStatus();
    if (!s) return;
    setStatus(s);
    setEnabled(s.enabled);
    setFilePath((prev) => prev || s.filePath);
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  useEffect(() => {
    setLimit(historyLimit);
  }, [historyLimit]);

  const doSave = async () => {
    if (busy) return;
    setBusy('save');
    try {
      const next = await saveSyncConfig({ enabled, filePath, maxHistory: limit });
      if (!next) {
        toast('保存失败：路径必须是绝对路径的 .json 文件', 'error');
        return;
      }
      updateSettings({ historyLimit: limit });
      setStatus(next);
      setFilePath(next.filePath);
      toast(enabled ? '已启用，正在上传本机数据' : '已保存（同步未启用）', 'success');
      if (enabled) {
        const r = await pushRemote(false);
        if (r.pushed) {
          const c = r.counts;
          toast(`已写入文件：历史 ${c?.history ?? 0} 条、进度 ${c?.progress ?? 0} 条`, 'success');
        }
        await refresh();
      }
    } finally {
      setBusy(null);
    }
  };

  const doPush = async () => {
    if (busy) return;
    setBusy('push');
    try {
      const r = await pushRemote(false);
      if (!r.pushed) {
        toast('上传失败：请确认已启用同步且已登录', 'error');
        return;
      }
      const c = r.counts;
      toast(`已上传：历史 ${c?.history ?? 0} 条、进度 ${c?.progress ?? 0} 条`, 'success');
      await refresh();
    } finally {
      setBusy(null);
    }
  };

  const doPull = async () => {
    if (busy) return;
    setBusy('pull');
    try {
      const r = await pullRemote();
      if (!r.applied) {
        toast('没有可合并的新数据', 'success');
        return;
      }
      toast('已合并文件中的数据，刷新后生效', 'success');
      if (r.settingsChanged) {
        setTimeout(() => window.location.reload(), 800);
      } else {
        await refresh();
      }
    } finally {
      setBusy(null);
    }
  };

  const updated = status?.updatedAt ? new Date(status.updatedAt).toLocaleString('zh-CN') : '—';

  return (
    <section>
      <SectionTitle
        title="跨设备同步"
        hint="把设置、观看记录与播放进度写进一个 JSON 文件，多台设备指向同一路径即可共用"
      />

      <div className="space-y-3">
        <ToggleRow
          label="启用文件同步"
          description="开启后本机数据会定时写入数据文件，启动时也会从文件合并一次；关闭不影响浏览器本地数据"
          checked={enabled}
          onChange={setEnabled}
        />

        <div>
          <div className="text-sm text-content mb-1">数据文件位置</div>
          <input
            className="input w-full !py-1.5 text-xs"
            value={filePath}
            spellCheck={false}
            onChange={(e) => setFilePath(e.target.value)}
            placeholder="D:\BaiduSyncdisk\LibreTV\libretv-sync.json"
          />
          <p className="text-[11px] text-faint mt-1">
            填绝对路径，放在百度云同步文件夹里即可多机共用（Windows 用反斜杠，macOS 填 /Users/你的用户名/…）。
            目录不存在会自动创建。
          </p>
        </div>

        <div>
          <div className="text-sm text-content mb-1">保留条数（历史 / 进度 / 搜索共用）</div>
          <div className="flex items-center gap-2">
            <input
              type="number"
              min={1}
              max={2000}
              className="input !py-1 !px-2 !rounded-lg text-xs w-24"
              value={limit}
              onChange={(e) => setLimit(Number(e.target.value) || 100)}
            />
            <span className="text-[11px] text-faint">
              默认 100；这是统一上限，同时约束观看历史、播放进度、搜索记录和删除标记，超出按时间删掉更早的
            </span>
          </div>
        </div>

        <div className="flex gap-2">
          <button className="btn-ghost flex-1 text-xs" onClick={doSave} disabled={busy !== null}>
            {busy === 'save' ? '保存中…' : '保存设置'}
          </button>
          <button className="btn-ghost flex-1 text-xs" onClick={doPush} disabled={busy !== null}>
            {busy === 'push' ? '上传中…' : '立即上传'}
          </button>
          <button className="btn-ghost flex-1 text-xs" onClick={doPull} disabled={busy !== null}>
            {busy === 'pull' ? '拉取中…' : '立即拉取'}
          </button>
        </div>

        <div className="rounded-lg border border-line px-3 py-2.5 space-y-1">
          <div className="flex items-center justify-between text-xs">
            <span className="text-faint">文件状态</span>
            <span className="text-content">
              {status ? (status.exists ? `已创建 · ${Math.max(1, Math.round(status.sizeBytes / 1024))} KB` : '尚未创建') : '读取中…'}
            </span>
          </div>
          <div className="flex items-center justify-between text-xs">
            <span className="text-faint">最后写入</span>
            <span className="text-content">{updated}</span>
          </div>
          <div className="flex items-center justify-between text-xs">
            <span className="text-faint">文件内条目</span>
            <span className="text-content">
              历史 {status?.counts.history ?? 0} · 进度 {status?.counts.progress ?? 0} · 配置{' '}
              {status?.counts.settings ?? 0} 项
            </span>
          </div>
          <p className="text-[11px] text-faint pt-1">
            写入时机：数据变动后 20 秒内自动推送，页面切走或关闭时再补一次；同一时间只改一台设备的设置更保险。
          </p>
        </div>
      </div>
    </section>
  );
}