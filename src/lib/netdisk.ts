/**
 * 网盘资源搜索的共享层（服务端与前端共用）：
 * 只做文件名判定、体积格式化与结果裁剪，不涉及任何凭据与网络请求。
 */

/** 可播放的视频后缀（含常见网盘分享用到的 ISO / TS 分片） */
const VIDEO_EXTENSIONS = new Set([
  'mp4',
  'mkv',
  'avi',
  'rmvb',
  'rm',
  'wmv',
  'mov',
  'flv',
  'ts',
  'm2ts',
  'mts',
  'webm',
  'm4v',
  'mpg',
  'mpeg',
  'iso',
  'm3u8',
]);

/** 按扩展名判断是否视频文件（大小写无关，忽略查询串） */
export function isVideoFileName(name: string): boolean {
  const clean = name.split(/[?#]/)[0];
  const dot = clean.lastIndexOf('.');
  if (dot < 0) return false;
  return VIDEO_EXTENSIONS.has(clean.slice(dot + 1).toLowerCase());
}

/** 体积格式化：B / KB / MB / GB / TB，保留一位小数 */
export function formatFileSize(bytes?: number): string {
  if (!bytes || bytes < 0) return '';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return `${unit === 0 ? value : value.toFixed(1)} ${units[unit]}`;
}

/** 网盘搜索结果条目（前端渲染只需要这些字段） */
export interface NetdiskResultItem {
  /** 网盘文件 id，播放时按它取直链 */
  fsId: string;
  /** 文件名（去扩展名后的片名由前端展示，这里保留原名便于核对） */
  name: string;
  /** 网盘内完整路径，用于区分同一片名的多个版本 */
  path: string;
  /** 体积（字节） */
  size?: number;
  /** 已格式化的体积文案 */
  sizeLabel: string;
}

/** 网盘授权状态（不含任何密钥明文） */
export interface NetdiskStatusPayload {
  /** 是否已填写开放平台应用的 API Key / Secret */
  hasCredentials: boolean;
  /** 是否已拿到 access_token */
  authorized: boolean;
  /** 授权账号昵称（百度返回时才有） */
  userName?: string;
  /** access_token 到期时间戳（毫秒） */
  expiresAt?: number;
  /** 已配置的 API Key 掩码，便于确认填的是哪一个应用 */
  appKeyMasked?: string;
}

/** 百度网盘搜索结果里的原始条目（只取用到的字段） */
export interface BaiduFileEntry {
  fs_id?: number | string;
  server_filename?: string;
  path?: string;
  size?: number;
  isdir?: number | string;
}

/**
 * 把百度返回的列表裁成前端结果条目：
 * 只保留视频文件、跳过目录，片名与路径空白的条目直接丢弃。
 */
export function toNetdiskResults(files: BaiduFileEntry[], limit = 50): NetdiskResultItem[] {
  const out: NetdiskResultItem[] = [];
  for (const file of files) {
    const name = (file.server_filename || '').trim();
    if (!name || !isVideoFileName(name)) continue;
    if (String(file.isdir ?? 0) === '1') continue;
    const fsId = file.fs_id === undefined || file.fs_id === null ? '' : String(file.fs_id);
    if (!fsId) continue;
    const size = typeof file.size === 'number' ? file.size : undefined;
    out.push({
      fsId,
      name,
      path: file.path || name,
      size,
      sizeLabel: formatFileSize(size),
    });
    if (out.length >= limit) break;
  }
  return out;
}
