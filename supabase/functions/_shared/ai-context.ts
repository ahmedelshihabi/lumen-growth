// Pure helpers for the ai-chat Edge Function: a compact data snapshot the
// model answers from, the system prompt, and parsing the model reply into
// text plus an optional action proposal. Unit tested in ai-context.test.ts.
import type { ApplyAction } from './meta-apply.ts';

export interface SnapshotCampaign {
  id: string; // external (Meta) campaign id - what meta-apply expects
  name: string;
  channel: string;
  status: string;
  daily_budget: number;
  spend: number;
  revenue: number;
  conversions: number;
  roas: number | null;
}

export interface Snapshot {
  range: { start: string; end: string };
  spend: number;
  revenue: number;
  conversions: number;
  roas: number | null;
  shopify: { orders: number; revenue: number; store_roas: number | null } | null;
  campaigns: SnapshotCampaign[]; // top by spend, max 10
}

const r2 = (v: number) => Math.round(v * 100) / 100;

/** Aggregate campaign-level insight rows (already range-filtered) into the snapshot. */
export function buildSnapshot(
  rows: readonly { channel: string; campaign_id: string; spend: number | string; revenue: number | string; conversions: number | string }[],
  meta: readonly { meta_campaign_id: string; channel: string; name: string; status: string | null; daily_budget: number | string | null }[],
  orders: readonly { total_price: number | string; cancelled_at: string | null; test: boolean }[],
  start: string,
  end: string,
): Snapshot {
  const n = (v: number | string | null | undefined) => (v === null || v === undefined ? 0 : Number(v));
  const metaOf = new Map(meta.map((c) => [`${c.channel}:${c.meta_campaign_id}`, c]));
  const byCampaign = new Map<string, { spend: number; revenue: number; conversions: number }>();
  let spend = 0, revenue = 0, conversions = 0;
  for (const r of rows) {
    const k = `${r.channel}:${r.campaign_id}`;
    const t = byCampaign.get(k) ?? { spend: 0, revenue: 0, conversions: 0 };
    t.spend += n(r.spend);
    t.revenue += n(r.revenue);
    t.conversions += n(r.conversions);
    byCampaign.set(k, t);
    spend += n(r.spend);
    revenue += n(r.revenue);
    conversions += n(r.conversions);
  }
  const campaigns: SnapshotCampaign[] = [...byCampaign.entries()]
    .map(([k, t]) => {
      const m = metaOf.get(k);
      return {
        id: m?.meta_campaign_id ?? k.split(':').slice(1).join(':'),
        name: m?.name ?? k,
        channel: m?.channel ?? k.split(':')[0],
        status: m?.status ?? 'UNKNOWN',
        daily_budget: n(m?.daily_budget),
        spend: r2(t.spend),
        revenue: r2(t.revenue),
        conversions: t.conversions,
        roas: t.spend > 0 ? r2(t.revenue / t.spend) : null,
      };
    })
    .sort((a, b) => b.spend - a.spend)
    .slice(0, 10);

  const real = orders.filter((o) => !o.cancelled_at && !o.test);
  const orderRevenue = r2(real.reduce((s, o) => s + n(o.total_price), 0));

  return {
    range: { start, end },
    spend: r2(spend),
    revenue: r2(revenue),
    conversions,
    roas: spend > 0 ? r2(revenue / spend) : null,
    shopify: real.length ? { orders: real.length, revenue: orderRevenue, store_roas: spend > 0 ? r2(orderRevenue / spend) : null } : null,
    campaigns,
  };
}

export function buildSystemPrompt(snapshot: Snapshot): string {
  return [
    'You are Lumen, the media-buying copilot inside the Lumen Growth ads dashboard.',
    'Answer questions about the workspace ad performance using ONLY the data snapshot below - never invent numbers. If the answer is not in the snapshot, say what is missing.',
    'Match the user\'s language (Arabic -> answer in Arabic, Egyptian dialect is welcome; English -> English). Be brief and concrete.',
    '',
    'Actions: you can PROPOSE changes on Meta campaigns (pause, activate, set a daily budget) with the propose_meta_actions tool - at most two actions, and a budget may at most double or quarter. Nothing executes when you call the tool: the user sees your proposal and must approve it before anything changes on Meta. TikTok and Shopify are read-only for now.',
    'Only propose an action when the user asked for a change or clearly wants a recommendation executed. Use the exact campaign ids from the snapshot.',
    '',
    `Data snapshot (last 30 days, ${snapshot.range.start} to ${snapshot.range.end}), all channels combined:`,
    JSON.stringify(snapshot),
  ].join('\n');
}

export interface AssistantReply {
  text: string;
  proposal: { summary: string; actions: ApplyAction[] } | null;
}

/** Parse the Anthropic messages API response into reply text + optional proposal. */
export function parseAssistantResponse(res: unknown): AssistantReply {
  const blocks = (res as { content?: unknown[] })?.content;
  if (!Array.isArray(blocks)) return { text: '', proposal: null };
  let text = '';
  let proposal: AssistantReply['proposal'] = null;
  for (const b of blocks) {
    const block = b as { type?: string; text?: string; name?: string; input?: unknown };
    if (block.type === 'text' && typeof block.text === 'string') text += (text ? '\n' : '') + block.text;
    if (block.type === 'tool_use' && block.name === 'propose_meta_actions') {
      const input = block.input as { summary?: unknown; actions?: unknown };
      if (Array.isArray(input?.actions) && input.actions.length > 0) {
        proposal = { summary: typeof input.summary === 'string' ? input.summary : '', actions: input.actions as ApplyAction[] };
      }
    }
  }
  return { text, proposal };
}
