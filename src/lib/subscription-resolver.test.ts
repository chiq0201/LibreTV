import { beforeEach, describe, expect, it, vi } from 'vitest';
import { extractCandidateUrls, extractJsonFromBinary, resolveSubscriptionConfig } from './subscription-resolver';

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
});
