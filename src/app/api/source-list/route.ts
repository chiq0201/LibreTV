import { NextResponse } from 'next/server';
import { guardRequest } from '@/lib/api-guard';
import { checkLiveUrlAllowed, checkUpstreamAllowed, isValidProxyUrl } from '@/lib/ssrf';
import { fetchUpstream } from '@/lib/fetch-utils';
import {
  describeParseStats,
  isTvboxPayload,
  mergeWarehousePayloads,
  parseSubscriptionJson,
  parseSubscriptionPayload,
  parseWarehouseRefs,
  withSkipped,
} from '@/lib/tvbox-parser';
import { TVBOX_UA, resolveSubscriptionConfig } from '@/lib/subscription-resolver';
import type { SourceListPayload } from '@/lib/types';

export const runtime = 'nodejs';

/** 多仓最多展开的子仓数：再多也很难在一屏里用上，且会拖长首次导入耗时 */
const MAX_WAREHOUSES = 8;
/** 单仓订阅的原始解析结果（点播/直播源未做公网校验） */
type ParsedSubscription = ReturnType<typeof parseSubscriptionPayload>;

/**
 * 展开多仓：并行拉取每个子仓，按名称加前缀合并。
 * 单个子仓失败不影响其余仓（计入 stats 的「子仓不可用」），全部失败才报错。
 */
async function expandWarehouses(refs: { url: string; name?: string }[]): Promise<ParsedSubscription> {
  const targets = refs.slice(0, MAX_WAREHOUSES);
  const overflow = refs.length - targets.length;
  const failures: string[] = [];
  const parts: { name?: string; payload: ParsedSubscription }[] = [];

  const results = await Promise.all(
    targets.map(async (ref) => {
      try {
        // 子仓同样要带 TVBOX UA：不少子仓按 UA 分流，浏览器 UA 只会拿到图片/导航页
        const res = await fetchUpstream(ref.url, {
          timeoutMs: 8000,
          headers: { 'User-Agent': TVBOX_UA, Accept: '*/*' },
        });
        if (!res.ok) {
          failures.push(ref.name || ref.url);
          return null;
        }
        const sub = parseSubscriptionPayload(parseSubscriptionJson(await res.text()));
        return { name: ref.name, payload: sub };
      } catch {
        failures.push(ref.name || ref.url);
        return null;
      }
    })
  );
  for (const item of results) if (item) parts.push(item);

  const merged = mergeWarehousePayloads(parts, failures);
  if (overflow > 0) {
    merged.stats = { ...merged.stats!, truncated: (merged.stats?.truncated ?? 0) + overflow };
  }
  return merged;
}

/**
 * 拉取远程数据源订阅，自动识别三种格式：
 * 1. LibreTV-SourceList JSON：{ name?, sources: [点播源], liveSources: [直播源] }（也接受裸数组与老格式）；
 * 2. TVBOX 配置 JSON：{ sites: [站点], lives: [直播源] }，仅导入直连类条目
 *    （type=1 的 Apple CMS 接口与 M3U 直播），Spider / XML 等跳过并计入统计；
 * 3. 影视仓 / TVBOX 多仓：{ urls: [...] } / { storeHouse: [...] } / 地址数组，
 *    逐个拉取子仓后合并（子仓名作为源名前缀），失败的子仓不阻断其余仓。
 *
 * 点播源与直播源的地址放行策略不同（点播一律拒绝内网，直播可用 LIVE_ALLOW_PRIVATE 放行），
 * 因此两类分别校验，不能共用一把尺子；被校验拦下的条目同样计入统计，便于前端说明导入结果。
 */
export async function GET(req: Request) {
  const guarded = guardRequest(req);
  if (guarded) return guarded;

  const requestUrl = new URL(req.url);
  const target = (requestUrl.searchParams.get('url') || '').trim();
  if (!/^https?:\/\//.test(target)) {
    return NextResponse.json({ error: '无效的订阅地址' }, { status: 400 });
  }

  const verdict = await checkUpstreamAllowed(target);
  if (!verdict.ok) {
    return NextResponse.json({ error: verdict.reason }, { status: 403 });
  }

  try {
    let parsed: ParsedSubscription;
    let via = target;
    try {
      // 入口解析：直连 JSON / 导航页展开 / 图片型接口的明文 JSON 兜底都在这一层
      const resolved = await resolveSubscriptionConfig(target);
      via = resolved.via;
      const json = resolved.json;
      // 单仓优先：含 sites/lives 的配置不能再当多仓展开
      const refs = isTvboxPayload(json) ? null : parseWarehouseRefs(json);
      parsed = refs ? await expandWarehouses(refs) : parseSubscriptionPayload(json);
    } catch (err) {
      return NextResponse.json(
        { error: err instanceof Error ? err.message : '订阅内容格式不正确' },
        { status: 400 }
      );
    }

    // 点播源：拒绝非公网地址（DNS 层校验在搜索/详情请求时另有兜底）
    const sources = parsed.sources.filter((s) => isValidProxyUrl(s.url));

    // 直播源：按直播策略校验，EPG 地址非法时丢弃该字段而非整条源
    const checkedLive = await Promise.all(
      parsed.liveSources.map(async (s) => {
        if (!(await checkLiveUrlAllowed(s.url)).ok) return null;
        if (s.epg && !(await checkLiveUrlAllowed(s.epg)).ok) return { ...s, epg: undefined };
        return s;
      })
    );
    const liveSources = checkedLive.filter((s): s is NonNullable<typeof s> => s !== null);

    // 被服务端校验拦下的条目也计入统计，用户能看清「配置里有 N 条却只导入 M 条」的原因
    const dropped = parsed.sources.length - sources.length + (parsed.liveSources.length - liveSources.length);
    const stats = withSkipped(parsed.stats, 'invalidUrl', dropped);

    if (sources.length === 0 && liveSources.length === 0) {
      const detail = describeParseStats(stats);
      return NextResponse.json(
        { error: detail ? `订阅未导入任何可用源：${detail}` : '订阅内容为空' },
        { status: 400 }
      );
    }

    const payload: SourceListPayload = {
      name: parsed.name,
      sources,
      liveSources,
      stats,
      // 入口页被展开时告诉前端「实际是从哪个地址取到的配置」，便于用户核对
      via: via === target ? undefined : via,
    };
    return NextResponse.json(payload);
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : '订阅拉取失败' },
      { status: 502 }
    );
  }
}
