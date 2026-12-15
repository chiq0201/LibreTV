import { describe, expect, it } from 'vitest';
import { isWarehousePayload, mergeWarehousePayloads, parseWarehouseRefs } from './tvbox-parser';
import type { SourceListPayload } from './types';

const payload = (sources: { name: string; url: string }[]): SourceListPayload => ({
  sources,
  liveSources: [],
  stats: { format: 'tvbox', skipped: 0, skippedByReason: {}, truncated: 0 },
});

describe('parseWarehouseRefs', () => {
  it('识别 urls 数组（影视仓/TVBOX 多仓标准写法），带名称', () => {
    const refs = parseWarehouseRefs({
      urls: [
        { url: 'https://a.example.com/tvbox.json', name: '甲仓' },
        { url: 'https://b.example.com/a.json' },
      ],
    });
    expect(refs).toEqual([
      { url: 'https://a.example.com/tvbox.json', name: '甲仓' },
      { url: 'https://b.example.com/a.json', name: 'b.example.com' },
    ]);
  });

  it('识别 storeHouse 字符串数组', () => {
    const refs = parseWarehouseRefs({ storeHouse: ['https://c.example.com/1.json', 'https://d.example.com/2.json'] });
    expect(refs?.map((r) => r.url)).toEqual(['https://c.example.com/1.json', 'https://d.example.com/2.json']);
  });

  it('识别裸字符串数组', () => {
    expect(parseWarehouseRefs(['https://e.example.com/x.json'])).toEqual([
      { url: 'https://e.example.com/x.json', name: 'e.example.com' },
    ]);
  });

  it('去重并跳过非 http(s) 地址', () => {
    const refs = parseWarehouseRefs({
      urls: ['https://f.example.com/x.json', 'https://f.example.com/x.json', './local.json', 'not-a-url'],
    });
    expect(refs).toHaveLength(1);
  });

  it('单仓（含 sites）不算多仓', () => {
    expect(isWarehousePayload({ sites: [{ api: 'https://a.com/api.php/provide/vod' }] })).toBe(false);
    expect(parseWarehouseRefs({ sites: [], lives: [] })).toBeNull();
  });

  it('普通 LibreTV 订阅不算多仓', () => {
    expect(isWarehousePayload({ sources: [{ name: 'a', url: 'https://a.com/api.php/provide/vod' }] })).toBe(false);
  });
});

describe('mergeWarehousePayloads', () => {
  it('按子仓名加前缀、跨仓去重、失败子仓计入跳过统计', () => {
    const merged = mergeWarehousePayloads(
      [
        {
          name: '甲仓',
          payload: payload([
            { name: '源1', url: 'https://a.com/api.php/provide/vod' },
            { name: '源2', url: 'https://b.com/api.php/provide/vod' },
          ]),
        },
        {
          name: '乙仓',
          payload: payload([{ name: '源1', url: 'https://b.com/api.php/provide/vod' }]),
        },
      ],
      ['坏仓.example.com']
    );

    expect(merged.sources.map((s) => s.name)).toEqual(['甲仓·源1', '甲仓·源2']);
    expect(merged.stats?.format).toBe('tvbox-multi');
    expect(merged.stats?.skipped).toBe(1);
    expect(merged.stats?.skippedByReason.warehouse).toBe(1);
    expect(merged.stats?.skippedSamples).toEqual(['坏仓.example.com']);
  });
});
