import fs from 'node:fs/promises';
import path from 'node:path';
import { toNetdiskResults, type BaiduFileEntry, type NetdiskResultItem, type NetdiskStatusPayload } from './netdisk';

/**
 * 百度网盘（开放平台 API）接入层：凭据与令牌落盘、设备码授权、按片名搜索、直链播放代理。
 *
 * 设计取舍：
 * - 用「设备码模式」而不是授权码模式：本地部署没有可登记的公网回调地址，
 *   设备码只要在浏览器输入一次 user_code，不需要回调域名（开放平台也推荐弱输入设备用这条）。
 * - 配置与令牌合并存一个 JSON（<安装目录>/data/netdisk-baidu.json），
 *   写文件沿用「临时文件 + rename」的原子写，避免网盘客户端同步到半截文件。
 * - 直链（dlink）必须带 `User-Agent: pan.baidu.com` 才能在浏览器里播放，
 *   而浏览器无法自定义该头，所以播放统一走本站的服务端代理（支持 Range 续播/拖动）。
 */

export const runtime = 'nodejs';

const BAIDU_OAUTH_BASE = 'https://openapi.baidu.com/oauth/2.0';
const BAIDU_PAN_BASE = 'https://pan.baidu.com/rest/2.0';
/** 百度对 xpan 接口要求带网盘 UA，缺了会直接返回 errno 2 / 认证失败 */
const BAIDU_UA = 'pan.baidu.com';
const REQUEST_TIMEOUT_MS = 12_000;
/** 令牌提前 60 秒刷新，避免请求途中过期 */
const TOKEN_EXPIRY_SKEW_MS = 60_000;

interface NetdiskStore {
  appKey?: string;
  appSecret?: string;
  accessToken?: string;
  refreshToken?: string;
  /** access_token 到期时间戳（毫秒） */
  expiresAt?: number;
  userName?: string;
  scope?: string;
  updatedAt?: number;
}

export interface DeviceCodePayload {
  deviceCode: string;
  userCode: string;
  verificationUrl: string;
  qrcodeUrl?: string;
  expiresIn: number;
  interval: number;
}

function storeFile(): string {
  const custom = process.env.NETDISK_BAIDU_FILE;
  return custom ? path.resolve(custom) : path.join(process.cwd(), 'data', 'netdisk-baidu.json');
}

async function readStore(): Promise<NetdiskStore> {
  try {
    const raw = await fs.readFile(storeFile(), 'utf8');
    const parsed = JSON.parse(raw) as NetdiskStore;
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    // 首次运行、文件缺失或损坏都按「未配置」处理，不让设置页 500
    return {};
  }
}

async function writeStore(next: NetdiskStore): Promise<void> {
  const file = storeFile();
  await fs.mkdir(path.dirname(file), { recursive: true });
  const body = JSON.stringify({ ...next, updatedAt: Date.now() }, null, 2);
  const tmp = `${file}.${process.pid}.tmp`;
  await fs.writeFile(tmp, body, 'utf8');
  await fs.rename(tmp, file);
}

/** 环境变量兜底：容器部署时不必把密钥写进文件 */
function credentialsFromEnv(): { appKey?: string; appSecret?: string } {
  return {
    appKey: process.env.BAIDU_NETDISK_APP_KEY?.trim() || undefined,
    appSecret: process.env.BAIDU_NETDISK_APP_SECRET?.trim() || undefined,
  };
}

async function loadCredentials(): Promise<{ appKey?: string; appSecret?: string; source: 'file' | 'env' | 'none' }> {
  const store = await readStore();
  if (store.appKey && store.appSecret) {
    return { appKey: store.appKey, appSecret: store.appSecret, source: 'file' };
  }
  const env = credentialsFromEnv();
  if (env.appKey && env.appSecret) return { ...env, source: 'env' };
  return { source: 'none' };
}

/** 掩码显示 API Key，便于确认填的是哪个应用 */
function maskKey(key?: string): string | undefined {
  if (!key) return undefined;
  if (key.length <= 8) return `${key.slice(0, 2)}****`;
  return `${key.slice(0, 4)}****${key.slice(-4)}`;
}

export async function baiduStatus(): Promise<NetdiskStatusPayload> {
  const [store, creds] = await Promise.all([readStore(), loadCredentials()]);
  const authorized = Boolean(store.accessToken && store.refreshToken);
  return {
    hasCredentials: creds.source !== 'none',
    authorized,
    userName: authorized ? store.userName : undefined,
    expiresAt: authorized ? store.expiresAt : undefined,
    appKeyMasked: maskKey(creds.appKey),
  };
}

/** 保存 API Key / Secret：换了应用就要重新授权，因此同时清掉旧令牌 */
export async function saveBaiduCredentials(appKey: string, appSecret: string): Promise<void> {
  const store = await readStore();
  await writeStore({
    appKey: appKey.trim(),
    appSecret: appSecret.trim(),
    // 保留账号昵称没有意义，令牌已作废
    userName: undefined,
    accessToken: undefined,
    refreshToken: undefined,
    expiresAt: undefined,
    scope: store.scope,
  });
}

/** 退出授权：只清令牌，保留应用凭据 */
export async function clearBaiduAuthorization(): Promise<void> {
  const store = await readStore();
  await writeStore({
    ...store,
    accessToken: undefined,
    refreshToken: undefined,
    expiresAt: undefined,
    userName: undefined,
  });
}

/** 彻底清除：删掉应用凭据与令牌（换应用或不再使用网盘时） */
export async function clearBaiduCredentials(): Promise<void> {
  await writeStore({});
}

async function baiduJson<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    ...init,
    headers: { 'User-Agent': BAIDU_UA, Accept: 'application/json', ...(init?.headers ?? {}) },
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    cache: 'no-store',
  });
  const text = await res.text();
  try {
    return JSON.parse(text) as T;
  } catch {
    throw new Error(`百度接口返回非 JSON（HTTP ${res.status}）`);
  }
}

/** 申请设备码（授权第一步）：返回 user_code 与授权网址，供用户在浏览器输入 */
export async function requestDeviceCode(): Promise<DeviceCodePayload> {
  const creds = await loadCredentials();
  if (!creds.appKey || !creds.appSecret) {
    throw new Error('请先在「百度网盘」设置里填写开放平台应用的 API Key 与 Secret Key');
  }
  const body = new URLSearchParams({
    client_id: creds.appKey,
    response_type: 'device_code',
    scope: 'basic,netdisk',
  });
  const data = await baiduJson<{
    device_code?: string;
    user_code?: string;
    verification_url?: string;
    qrcode_url?: string;
    expires_in?: number;
    interval?: number;
    error?: string;
    error_description?: string;
  }>(`${BAIDU_OAUTH_BASE}/device/code`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: body.toString(),
  });
  if (data.error || !data.device_code || !data.user_code) {
    throw new Error(data.error_description || data.error || '申请设备码失败，请检查 API Key 是否正确');
  }
  return {
    deviceCode: data.device_code,
    userCode: data.user_code,
    verificationUrl: data.verification_url || 'https://openapi.baidu.com/device',
    qrcodeUrl: data.qrcode_url,
    expiresIn: data.expires_in ?? 1800,
    interval: data.interval ?? 5,
  };
}

interface TokenResponse {
  access_token?: string;
  refresh_token?: string;
  expires_in?: number;
  scope?: string;
  error?: string;
  error_description?: string;
}

/** 拉账号昵称（失败不影响授权结果，只是设置页少一行信息） */
async function fetchUserName(accessToken: string): Promise<string | undefined> {
  try {
    const data = await baiduJson<{ baidu_name?: string; netdisk_name?: string; errno?: number }>(
      `${BAIDU_PAN_BASE}/xpan/nas?method=uinfo&access_token=${encodeURIComponent(accessToken)}`
    );
    return data.netdisk_name || data.baidu_name || undefined;
  } catch {
    return undefined;
  }
}

async function persistToken(token: TokenResponse, fallbackRefresh?: string): Promise<void> {
  const store = await readStore();
  const accessToken = token.access_token as string;
  await writeStore({
    ...store,
    accessToken,
    refreshToken: token.refresh_token || fallbackRefresh || store.refreshToken,
    expiresAt: Date.now() + (token.expires_in ?? 30 * 24 * 3600) * 1000,
    scope: token.scope || store.scope,
    userName: (await fetchUserName(accessToken)) || store.userName,
  });
}

/**
 * 用设备码换令牌（授权第二步）：用户还没在网页确认时返回 `{ pending: true }`，
 * 前端按 interval 轮询即可，不算错误。
 */
export async function exchangeDeviceCode(deviceCode: string): Promise<{ pending: boolean }> {
  const creds = await loadCredentials();
  if (!creds.appKey || !creds.appSecret) throw new Error('缺少 API Key / Secret Key');
  const body = new URLSearchParams({
    grant_type: 'device_token',
    code: deviceCode,
    client_id: creds.appKey,
    client_secret: creds.appSecret,
  });
  const data = await baiduJson<TokenResponse>(`${BAIDU_OAUTH_BASE}/token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: body.toString(),
  });
  if (data.access_token) {
    await persistToken(data);
    return { pending: false };
  }
  const err = data.error || '';
  // 百度在用户尚未确认时返回 authorization_pending / authorization_waiting 等
  if (/pending|waiting|authorization/i.test(err)) return { pending: true };
  throw new Error(data.error_description || err || '换取令牌失败，请重新获取设备码');
}

/** 拿可用的 access_token：临近过期就先用 refresh_token 续期 */
export async function ensureAccessToken(): Promise<string> {
  return tokenFromStore(await readStore());
}

async function tokenFromStore(store: NetdiskStore): Promise<string> {
  if (store.accessToken && store.expiresAt && store.expiresAt - TOKEN_EXPIRY_SKEW_MS > Date.now()) {
    return store.accessToken;
  }
  if (!store.refreshToken) throw new Error('账号未授权，请先在「百度网盘」页面完成授权');
  const creds = await loadCredentials();
  if (!creds.appKey || !creds.appSecret) throw new Error('缺少 API Key / Secret Key');
  const body = new URLSearchParams({
    grant_type: 'refresh_token',
    refresh_token: store.refreshToken,
    client_id: creds.appKey,
    client_secret: creds.appSecret,
  });
  const data = await baiduJson<TokenResponse>(`${BAIDU_OAUTH_BASE}/token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: body.toString(),
  });
  if (!data.access_token) {
    throw new Error(data.error_description || '刷新 access_token 失败，请重新授权');
  }
  await persistToken(data, store.refreshToken);
  return data.access_token;
}

/** 按片名搜索网盘文件（全盘递归），只保留视频 */
export async function searchBaiduVideos(keyword: string, dir = '/'): Promise<NetdiskResultItem[]> {
  const token = await ensureAccessToken();
  const query = new URLSearchParams({
    method: 'search',
    access_token: token,
    key: keyword,
    dir,
    recursion: '1',
    page: '1',
    num: '100',
    web: '1',
  });
  const data = await baiduJson<{ errno?: number; list?: BaiduFileEntry[]; request_id?: number }>(
    `${BAIDU_PAN_BASE}/xpan/file?${query.toString()}`
  );
  if (data.errno && data.errno !== 0) {
    throw new Error(describeErrno(data.errno));
  }
  return toNetdiskResults(data.list ?? []);
}

/** 取文件直链（dlink 有效期约 8 小时，所以每次播放前现取） */
async function fetchDlink(fsId: string, token: string): Promise<string> {
  const query = new URLSearchParams({
    method: 'filemetas',
    access_token: token,
    fsids: `[${fsId}]`,
    dlink: '1',
  });
  const data = await baiduJson<{
    errno?: number;
    list?: { dlink?: string; fs_id?: number }[];
  }>(`${BAIDU_PAN_BASE}/xpan/multimedia?${query.toString()}`);
  if (data.errno && data.errno !== 0) throw new Error(describeErrno(data.errno));
  const dlink = data.list?.find((item) => String(item.fs_id) === fsId)?.dlink;
  if (!dlink) throw new Error('未能获取该文件的播放直链（可能是分享文件或不支持的类型）');
  return dlink;
}

/**
 * 播放代理：把浏览器请求（含 Range）转发给百度直链。
 * 返回上游响应，调用方负责透传状态码与关键响应头（Range 续传必须原样返回 206）。
 */
export async function openBaiduStream(req: Request, fsId: string): Promise<Response> {
  const token = await ensureAccessToken();
  const dlink = await fetchDlink(fsId, token);
  const url = `${dlink}${dlink.includes('?') ? '&' : '?'}access_token=${encodeURIComponent(token)}`;
  const range = req.headers.get('range');
  const res = await fetch(url, {
    headers: {
      'User-Agent': BAIDU_UA,
      ...(range ? { Range: range } : {}),
    },
    signal: AbortSignal.timeout(60_000),
    cache: 'no-store',
  });
  return res;
}

/** 把百度 errno 翻译成人话，未收录的带上原始码 */
function describeErrno(errno: number): string {
  const map: Record<number, string> = {
    [-6]: '授权已失效，请重新授权百度网盘',
    2: '百度接口参数错误（多为未授权或 UA 不被接受）',
    111: 'access_token 已过期，请重新授权',
    31023: '参数错误，请检查搜索关键词',
    31034: '没有权限访问该目录（需应用具备网盘权限）',
    31066: '文件不存在或已被移走',
    42211: '该文件不支持播放',
  };
  return map[errno] || `百度网盘接口返回错误码 ${errno}`;
}
