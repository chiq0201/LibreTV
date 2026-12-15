import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  extractCandidateUrls,
  extractJsonFromBinary,
  extractJsonFromImagePayload,
  resolveSubscriptionConfig,
  stripJsonComments,
} from './subscription-resolver';

/**
 * 订阅入口解析单测：导航页展开、JS 跳转、图片伪装接口的明文 JSON 兜底。
 * fetchUpstream 一律 mock（按 URL 返回预置响应），不产生真实网络请求。
 */

const state = vi.hoisted(() => ({
  routes: new Map<string, { body: string | Buffer; contentType: string }>(),
}));

vi.mock('@/lib/fetch-utils', () => ({
  fetchUpstream: vi.fn(async (url: string) => {
    const hit = state.routes.get(url);
    if (!hit) return new Response('not found', { status: 404, headers: { 'content-type': 'text/plain' } });
    const body = typeof hit.body === 'string' ? hit.body : new Uint8Array(hit.body);
    return new Response(body, { status: 200, headers: { 'content-type': hit.contentType } });
  }),
}));

const SITE = { name: '正版源', type: 1, api: 'https://vod.example.com/api.php/provide/vod' };

beforeEach(() => {
  state.routes.clear();
});

describe('extractCandidateUrls', () => {
  it('优先取「点击复制」里的地址，其次链接，并过滤图片/脚本与自身', () => {
    const html = `
      <a href="https://site.example.com/logo.png">logo</a>
      <div data-clipboard-text="https://a.example.com/tv.json"></div>
      <div data-clipboard-text="https://b.example.com/box.json"></div>
      <a href="/relative/x.json">x</a>
    `;
    expect(extractCandidateUrls(html, 'https://site.example.com/tv')).toEqual([
      'https://a.example.com/tv.json',
      'https://b.example.com/box.json',
      'https://site.example.com/relative/x.json',
    ]);
  });

  it('识别 JS 跳转地址', () => {
    const html = `<html><script>window.location.replace('https://cdn.example.com/c.json?x=1')</script></html>`;
    expect(extractCandidateUrls(html, 'https://entry.example.com/tv')).toEqual(['https://cdn.example.com/c.json?x=1']);
  });
});

describe('extractJsonFromBinary', () => {
  it('能在图片字节里捞出追加的明文 JSON', () => {
    const img = '\u00ff\u00d8\u00ff\u00e0 JFIF ...binary... ';
    const json = JSON.stringify({ sites: [SITE] });
    const parsed = extractJsonFromBinary(img + json) as { sites?: unknown[] };
    expect(parsed?.sites).toHaveLength(1);
  });

  it('没有 JSON 片段时返回 undefined', () => {
    expect(extractJsonFromBinary('\u00ff\u00d8\u00ff\u00e0 纯图片')).toBeUndefined();
  });
});

describe('stripJsonComments', () => {
  it('去掉注释行，但保留字符串里的 //', () => {
    const src = `{
      // 停用的站点
      "sites": [{ "api": "https://a.example.com/api.php/provide/vod" }]
    }`;
    const out = stripJsonComments(src);
    expect(out).not.toContain('停用的站点');
    expect(out).toContain('https://a.example.com/api.php/provide/vod');
    expect(JSON.parse(out)).toMatchObject({ sites: [{ api: 'https://a.example.com/api.php/provide/vod' }] });
  });
});

describe('extractJsonFromImagePayload', () => {
  it('能从 JPEG 尾部的「盐 + base64」里解出带注释的配置', () => {
    const json = `{
      "spider": "https://spider.example.com/x.jar",
      //{"name":"已停用","type":3,"api":"csp_Stop"},
      "sites": [{ "name": "正版源", "type": 1, "api": "https://vod.example.com/api.php/provide/vod" }]
    }`;
    const b64 = Buffer.from(json, 'utf8').toString('base64');
    // 模拟真实形态：JPEG 头 + 随机盐（8 字符）+ base64，中间插干扰字符
    const noise = b64.slice(0, 100) + '**' + b64.slice(100);
    const payload = '\u00ff\u00d8\u00ff\u00e0JFIF' + 'ZtHuXsxs' + noise;

    const got = extractJsonFromImagePayload(payload) as { sites?: { name: string }[] };
    expect(got?.sites?.[0]?.name).toBe('正版源');
  });

  it('纯图片（没有 base64 配置）返回 undefined', () => {
    expect(extractJsonFromImagePayload('\u00ff\u00d8\u00ff\u00e0JFIFbinary')).toBeUndefined();
  });
});

describe('resolveSubscriptionConfig', () => {
  it('直连 JSON 直接用，via 就是用户填的地址', async () => {
    state.routes.set('https://feed.example.com/a.json', {
      body: JSON.stringify({ urls: [{ url: 'https://w.example.com/1.json', name: '甲仓' }] }),
      contentType: 'application/json',
    });
    const got = await resolveSubscriptionConfig('https://feed.example.com/a.json');
    expect(got.via).toBe('https://feed.example.com/a.json');
    expect(got.json).toMatchObject({ urls: [{ name: '甲仓' }] });
  });

  it('导航页里自动挑出可用的配置地址（第一个 404 时落到第二个）', async () => {
    state.routes.set('http://www.example.com/tv', {
      body: `<html><body>
        <div data-clipboard-text="http://dead.example.com/a.json"></div>
        <div data-clipboard-text="http://live.example.com/b.json"></div>
      </body></html>`,
      contentType: 'text/html',
    });
    state.routes.set('http://live.example.com/b.json', {
      body: JSON.stringify({ sites: [SITE] }),
      contentType: 'application/json',
    });

    const got = await resolveSubscriptionConfig('http://www.example.com/tv');
    expect(got.via).toBe('http://live.example.com/b.json');
    expect(got.json).toMatchObject({ sites: [{ name: '正版源' }] });
  });

  it('JS 挑战页跟一跳后拿到 JSON', async () => {
    state.routes.set('https://proxy.example.com/x.json', {
      body: `<html><script>window.location.replace('https://proxy.example.com/x.json?ch=1&js=t')</script></html>`,
      contentType: 'text/html',
    });
    state.routes.set('https://proxy.example.com/x.json?ch=1&js=t', {
      body: JSON.stringify({ sites: [SITE] }),
      contentType: 'application/json',
    });

    const got = await resolveSubscriptionConfig('https://proxy.example.com/x.json');
    expect(got.via).toBe('https://proxy.example.com/x.json?ch=1&js=t');
  });

  it('图片型接口没有明文 JSON 时报出可读原因', async () => {
    state.routes.set('http://www.example.com/tv', {
      body: Buffer.from('\u00ff\u00d8\u00ff\u00e0JFIF binary only', 'latin1'),
      contentType: 'image/x-ms-bmp',
    });

    await expect(resolveSubscriptionConfig('http://www.example.com/tv')).rejects.toThrow(/图片/);
  });

  it('图片型接口的 base64 尾巴能解出配置时直接导入（饭太硬那种）', async () => {
    const json = `{
      "spider": "https://spider.example.com/x.jar",
      //{"name":"已停用","type":3,"api":"csp_Stop"},
      "sites": [{ "name": "正版源", "type": 1, "api": "https://vod.example.com/api.php/provide/vod" }]
    }`;
    const b64 = Buffer.from(json, 'utf8').toString('base64');
    const payload = '\u00ff\u00d8\u00ff\u00e0JFIF\u00ff\u00d9' + 'ZtHuXsxs' + b64;
    state.routes.set('http://www.example.com/tv', {
      body: Buffer.from(payload, 'latin1'),
      contentType: 'image/x-ms-bmp',
    });

    const got = await resolveSubscriptionConfig('http://www.example.com/tv');
    expect(got.via).toBe('http://www.example.com/tv');
    expect(got.json).toMatchObject({ sites: [{ name: '正版源' }] });
  });
});
