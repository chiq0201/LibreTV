import { fetchUpstream } from './fetch-utils';
import { parseSubscriptionJson } from './tvbox-parser';

/**
 * 订阅入口解析：把「用户随手粘进来的那种地址」尽量变成能用的配置。
 *
 * 现实里 TVBox / 影视仓 生态的「接口地址」常见三种形态，只有第三种本站能直接吃：
 * 1. 伪装/加密型：`/tv` 返回一张 bmp/jpg 图片，App 侧解密后才是 JSON（`in.bmp` 是典型）；
 * 2. 入口 / 导航型：返回一个网页，里面列着若干真正的接口地址（`<a>`、`data-clipboard-text`、
 *    `location.replace('...')` 跳转的都是）；
 * 3. 直连 JSON：`{"urls":[...]}` 多仓 或 `{"sites":[...]}` 单仓。
 *
 * 本模块负责把 2 展开（顺带跟随 JS 跳转）、把 1 里少量「明文 JSON 追加在图片后」的也捞出来；
 * 真正的加密接口无法解析，会给出明确原因而不是一句「不是合法的 JSON」。
 *
 * UA 必须伪装成 TVBOX 客户端：不少站点按 UA 分流，普通浏览器拿到的只是图片或导航页。
 */

/** TVBOX 客户端常用的 okhttp UA：命中「按 UA 分流」的站点 */
export const TVBOX_UA = 'okhttp/3.12.0';
/** 备用 UA：部分站点只认壳名，不认 okhttp 版本 */
const TVBOX_UA_ALT = 'TVBox';

const FETCH_TIMEOUT_MS = 8000;
/** 入口页里最多再试几个候选地址，避免一次订阅拉十几个域名 */
const MAX_CANDIDATES = 6;

export interface ResolveStep {
  url: string;
  result: string;
}

export interface ResolvedConfig {
  json: unknown;
  /** 实际拿到配置的地址（入口页展开后可能与用户填的不同） */
  via: string;
  /** 解析过程轨迹，失败时用来向用户解释 */
  trace: ResolveStep[];
}

interface FetchedText {
  /** UTF-8 解码后的正文（JSON / HTML 都用它，中文才不会变成乱码） */
  text: string;
  /** 逐字节视图：只在「扫图片里有没有明文 JSON」时用 */
  raw: string;
  contentType: string;
  finalUrl: string;
}

/** 抓文本：带上 TVBOX UA，交给 fetchUpstream 处理超时与逐跳 SSRF 校验 */
async function fetchText(url: string, ua: string): Promise<FetchedText> {
  const res = await fetchUpstream(url, {
    timeoutMs: FETCH_TIMEOUT_MS,
    headers: { 'User-Agent': ua, Accept: '*/*' },
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const contentType = (res.headers.get('content-type') || '').toLowerCase();
  const buffer = Buffer.from(await res.arrayBuffer());
  return {
    text: buffer.toString('utf8'),
    raw: buffer.toString('latin1'),
    contentType,
    finalUrl: res.url || url,
  };
}

/**
 * 去掉 JSON 里的 `//` 行注释与 `/* *\/` 块注释（字符串内的 `//` 原样保留）。
 *
 * 现实里不少配置仓用注释行来「停用」某些站点（饭太硬就是把失效条目整行 `//` 掉），
 * 标准 JSON.parse 遇到这种会直接报错，先清掉才能解析。
 */
export function stripJsonComments(text: string): string {
  if (!text.includes('//') && !text.includes('/*')) return text;
  let out = '';
  let inString = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inString) {
      out += ch;
      if (ch === '\\') {
        if (i + 1 < text.length) out += text[i + 1];
        i += 1;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }
    if (ch === '"') {
      inString = true;
      out += ch;
      continue;
    }
    if (ch === '/' && text[i + 1] === '/') {
      while (i < text.length && text[i] !== '\n') i += 1;
      out += '\n';
      continue;
    }
    if (ch === '/' && text[i + 1] === '*') {
      i += 2;
      while (i < text.length && !(text[i] === '*' && text[i + 1] === '/')) i += 1;
      i += 1;
      continue;
    }
    out += ch;
  }
  return out;
}

/** 宽松解析：原样解析失败时，去掉注释再试一次 */
function parseLoose(text: string): unknown {
  try {
    return parseSubscriptionJson(text);
  } catch (err) {
    const cleaned = stripJsonComments(text);
    if (cleaned === text) throw err;
    return parseSubscriptionJson(cleaned);
  }
}

/** 文本是否已经是可解析的订阅 JSON（允许 `//` 注释行） */
export function looksLikeJsonText(text: string): boolean {
  const head = text.replace(/^\uFEFF/, '').trimStart();
  if (!head) return false;
  if (head[0] !== '{' && head[0] !== '[') return false;
  try {
    parseLoose(text);
    return true;
  } catch {
    return false;
  }
}

/** 是否像网页（导航页 / 挑战页 / 报错页） */
export function looksLikeHtml(text: string, contentType: string): boolean {
  if (contentType.includes('text/html')) return true;
  const head = text.slice(0, 400).toLowerCase();
  return head.includes('<html') || head.includes('<!doctype') || head.includes('<script');
}

/** 是否图片（伪装/加密型接口） */
export function looksLikeImage(contentType: string, text: string): boolean {
  if (contentType.startsWith('image/')) return true;
  // 有些站不声明 content-type：看文件头（JPEG / BMP / PNG / GIF）
  const head = text.slice(0, 4);
  return head.startsWith('\u00ff\u00d8\u00ff') || head.startsWith('BM') || head.startsWith('\u0089PNG') || head.startsWith('GIF8');
}

/** 从 i 处的 `{` 开始，按括号配平切出一段完整 JSON 文本（找不到返回 undefined） */
function sliceBalancedJson(text: string, start: number): string | undefined {
  let depth = 0;
  let inString = false;
  for (let i = start; i < text.length && i - start < 4_000_000; i++) {
    const ch = text[i];
    if (inString) {
      if (ch === '\\') i += 1;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') inString = true;
    else if (ch === '{' || ch === '[') depth += 1;
    else if (ch === '}' || ch === ']') {
      depth -= 1;
      if (depth === 0) return text.slice(start, i + 1);
    }
  }
  return undefined;
}

/**
 * 明文 JSON 藏在图片/网页字节里的情况：找 `"sites"` / `"urls"` / `"spider"` 附近的 `{`，
 * 向前回溯到最近的起点，再配平解析。纯图片（没有任何 JSON 片段）返回 undefined。
 */
export function extractJsonFromBinary(text: string): unknown | undefined {
  const anchors = ['"sites"', '"urls"', '"storeHouse"', '"spider"'];
  for (const anchor of anchors) {
    let idx = text.indexOf(anchor);
    let guard = 0;
    while (idx >= 0 && guard < 4) {
      guard += 1;
      const start = text.lastIndexOf('{', idx);
      if (start < 0) break;
      const sliced = sliceBalancedJson(text, start);
      if (sliced) {
        try {
          return parseSubscriptionJson(sliced);
        } catch {
          /* 配平了但不是合法 JSON，继续向前找 */
        }
      }
      idx = text.indexOf(anchor, idx + anchor.length);
    }
  }
  return undefined;
}

/**
 * 「图片伪装」接口的主流做法：一张正常 JPEG + 在 END 标记（FF D9）之后追加 base64 文本，
 * 前面还有几个字节的随机盐、中间偶尔插入非 base64 字符做干扰（如 `**`）。
 * 这里按「跳过 0~16 个盐字符 + 只保留 base64 字符 + 解码后必须像配置」的方式暴力试出来。
 */
export function extractJsonFromImagePayload(text: string): unknown | undefined {
  const eoi = text.lastIndexOf('\u00ff\u00d9');
  const tails = eoi >= 0 ? [text.slice(eoi + 2), text] : [text];

  for (const tail of tails) {
    const trimmed = tail.trim();
    if (trimmed.length < 200) continue;
    for (let salt = 0; salt <= 16; salt++) {
      const body = trimmed.slice(salt).replace(/[^A-Za-z0-9+/=]/g, '');
      if (body.length < 200) continue;
      let decoded: string;
      try {
        decoded = Buffer.from(body, 'base64').toString('utf8');
      } catch {
        continue;
      }
      if (!decoded.includes('"sites"') && !decoded.includes('"urls"') && !decoded.includes('"storeHouse"')) {
        continue;
      }
      const start = decoded.indexOf('{');
      if (start < 0) continue;
      try {
        return parseLoose(decoded.slice(start));
      } catch {
        const sliced = sliceBalancedJson(decoded, start);
        if (sliced) {
          try {
            return parseLoose(sliced);
          } catch {
            /* 盐猜错或内容损坏，继续下一个偏移 */
          }
        }
      }
    }
  }
  return undefined;
}

/** 从入口网页里挖出候选配置地址：优先「点击复制」区，其次跳转目标，最后兜底全页链接 */
export function extractCandidateUrls(html: string, baseUrl: string, limit = MAX_CANDIDATES): string[] {
  const buckets: string[][] = [];

  const collect = (re: RegExp): string[] => {
    const out: string[] = [];
    for (const m of html.matchAll(re)) {
      if (m[1]) out.push(m[1]);
    }
    return out;
  };

  // 1. 「接口配置（点击复制）」这类页面把真地址放在 data-clipboard-text / data-clipboard
  buckets.push(collect(/data-clipboard-text\s*=\s*["']([^"']+)["']/gi));
  buckets.push(collect(/data-clipboard(?:-target)?\s*=\s*["']([^"']+)["']/gi));
  // 2. JS 跳转（挑战页/加载页）：location.replace('...') / location.href = '...'
  buckets.push(collect(/location\.(?:replace|assign)\(\s*['"]([^'"()]+)['"]/gi));
  buckets.push(collect(/location\.href\s*=\s*['"]([^'"]+)['"]/gi));
  // 3. 普通链接
  buckets.push(collect(/href\s*=\s*["']([^"'#]+)["']/gi));
  // 4. 兜底：正文里裸的 URL
  buckets.push(collect(/https?:\/\/[^\s"'<>\\]+/gi));

  const seen = new Set<string>();
  const out: string[] = [];
  const blocked = /\.(png|jpe?g|gif|svg|webp|ico|css|js|woff2?)(\?|$)/i;

  for (const bucket of buckets) {
    for (const raw of bucket) {
      let abs: string;
      try {
        abs = new URL(raw.trim(), baseUrl).href;
      } catch {
        continue;
      }
      if (!/^https?:\/\//i.test(abs)) continue;
      if (blocked.test(abs)) continue;
      if (abs === baseUrl) continue;
      if (seen.has(abs)) continue;
      seen.add(abs);
      out.push(abs);
      if (out.length >= limit) return out;
    }
  }
  return out;
}

/** 跟一层 JS 跳转：挑战页（gh-proxy 等）的正文只有一个 location.replace 的地址 */
function jsRedirectTarget(text: string, baseUrl: string): string | undefined {
  const m = text.match(/location\.(?:replace|assign)\(\s*['"]([^'"()]+)['"]/i) || text.match(/location\.href\s*=\s*['"]([^'"]+)['"]/i);
  if (!m) return undefined;
  try {
    return new URL(m[1], baseUrl).href;
  } catch {
    return undefined;
  }
}

/** 把一次抓取结果归类成：json / html / image / unknown */
function classify(fetched: FetchedText): 'json' | 'html' | 'image' | 'unknown' {
  if (looksLikeJsonText(fetched.text)) return 'json';
  if (looksLikeHtml(fetched.text, fetched.contentType)) return 'html';
  if (looksLikeImage(fetched.contentType, fetched.raw)) return 'image';
  return 'unknown';
}

/**
 * 解析订阅入口：直连 JSON 直接用；导航页展开候选；图片尝试捞明文 JSON。
 * 失败时抛出的错误带「试过哪些地址、分别为什么不行」，便于用户定位。
 */
export async function resolveSubscriptionConfig(input: string): Promise<ResolvedConfig> {
  const trace: ResolveStep[] = [];
  const failures: string[] = [];

  const attempt = async (url: string, ua: string): Promise<ResolvedConfig | { html: FetchedText } | null> => {
    let fetched: FetchedText;
    try {
      fetched = await fetchText(url, ua);
    } catch (err) {
      trace.push({ url, result: err instanceof Error ? err.message : '请求失败' });
      return null;
    }

    let kind = classify(fetched);
    if (kind === 'html') {
      // JS 挑战页：跟一层再说（gh-proxy 这类只跳一次，跳到的是带签名参数的同一地址）
      const next = jsRedirectTarget(fetched.text, fetched.finalUrl);
      if (next && next !== url) {
        try {
          const hopped = await fetchText(next, ua);
          const hoppedKind = classify(hopped);
          if (hoppedKind === 'json') {
            trace.push({ url: next, result: 'JSON' });
            return { json: parseLoose(hopped.text), via: next, trace };
          }
          fetched = hopped;
          kind = hoppedKind;
        } catch {
          /* 跳转失败就按原页面继续挖候选 */
        }
      }
    }

    if (kind === 'json') {
      trace.push({ url, result: 'JSON' });
      return { json: parseLoose(fetched.text), via: url, trace };
    }
    if (kind === 'image') {
      // 先按「JPEG + base64 尾巴」这条主流伪装路线解，再退回搜明文 JSON
      const payload = extractJsonFromImagePayload(fetched.raw);
      if (payload) {
        trace.push({ url, result: '图片尾部 base64 解出配置' });
        return { json: payload, via: url, trace };
      }
      const embedded = extractJsonFromBinary(fetched.raw);
      if (embedded) {
        trace.push({ url, result: '图片里含明文 JSON' });
        return { json: embedded, via: url, trace };
      }
      trace.push({ url, result: '返回图片（未能解出配置）' });
      return null;
    }
    if (kind === 'html') {
      trace.push({ url, result: '返回网页（入口/导航页）' });
      return { html: fetched };
    }
    trace.push({ url, result: '内容既不是 JSON 也不是网页' });
    return null;
  };

  // 第一轮：okhttp UA；拿不到 JSON 也没拿到网页（图片/超时）时换 TVBox UA 再试一次
  let first = await attempt(input, TVBOX_UA);
  if (first && 'json' in first) return first;
  if (!first || !('html' in first)) {
    const alt = await attempt(input, TVBOX_UA_ALT);
    if (alt && 'json' in alt) return alt;
    if (alt && 'html' in alt) first = alt;
  }

  const entry = first && 'html' in first ? first.html : undefined;
  if (!entry) {
    throw new Error(`订阅入口无法解析：${trace.map((t) => `${t.url} → ${t.result}`).join('；')}`);
  }

  // 第二轮：从入口页里挖候选地址，逐个试
  const candidates = extractCandidateUrls(entry.text, entry.finalUrl);
  if (candidates.length === 0) {
    throw new Error('这个地址是一个网页，但页面里没有找到任何配置地址');
  }
  for (const candidate of candidates) {
    const got = await attempt(candidate, TVBOX_UA);
    if (got && 'json' in got) {
      return { json: got.json, via: candidate, trace };
    }
    if (!got) failures.push(candidate);
  }

  const detail = trace
    .filter((t) => candidates.includes(t.url))
    .slice(0, 3)
    .map((t) => `${new URL(t.url).host} → ${t.result}`)
    .join('；');
  throw new Error(
    `这个地址是导航/入口页，里面的接口地址都没能取到配置${detail ? `（${detail}）` : ''}。` +
      '这类接口通常是给 TVBOX / 影视仓 客户端解密用的，请换一个浏览器直接能打开成 JSON 的地址'
  );
}
