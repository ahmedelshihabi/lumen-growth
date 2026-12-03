import { describe, expect, it } from 'vitest';
import { buildSnapshot, buildSystemPrompt, parseAssistantResponse } from './ai-context.ts';

const rows = [
  { channel: 'meta', campaign_id: 'c1', spend: 100, revenue: 400, conversions: 10 },
  { channel: 'meta', campaign_id: 'c1', spend: 50, revenue: 100, conversions: 2 },
  { channel: 'tiktok', campaign_id: 'c1', spend: 25, revenue: 75, conversions: 1 },
];
const meta = [
  { meta_campaign_id: 'c1', channel: 'meta', name: 'Prospecting', status: 'ACTIVE', daily_budget: 40 },
  { meta_campaign_id: 'c1', channel: 'tiktok', name: 'TT Spark', status: 'ACTIVE', daily_budget: null },
];

describe('buildSnapshot', () => {
  it('aggregates per channel-campaign and overall, same external id kept separate', () => {
    const s = buildSnapshot(rows, meta, [], '2026-11-01', '2026-11-30');
    expect(s.spend).toBe(175);
    expect(s.revenue).toBe(575);
    expect(s.conversions).toBe(13);
    expect(s.roas).toBe(3.29);
    expect(s.campaigns).toHaveLength(2);
    expect(s.campaigns[0]).toMatchObject({ id: 'c1', name: 'Prospecting', channel: 'meta', spend: 150, roas: 3.33, daily_budget: 40 });
    expect(s.campaigns[1]).toMatchObject({ name: 'TT Spark', channel: 'tiktok', spend: 25 });
    expect(s.shopify).toBeNull();
  });

  it('includes the shopify block when real orders exist', () => {
    const s = buildSnapshot(rows, meta, [
      { total_price: 300, cancelled_at: null, test: false },
      { total_price: 100, cancelled_at: null, test: true },
    ], '2026-11-01', '2026-11-30');
    expect(s.shopify).toEqual({ orders: 1, revenue: 300, store_roas: 1.71 });
  });

  it('null rates with no spend', () => {
    const s = buildSnapshot([], [], [], '2026-11-01', '2026-11-30');
    expect(s.roas).toBeNull();
    expect(s.campaigns).toEqual([]);
  });
});

describe('buildSystemPrompt', () => {
  it('embeds the snapshot JSON and the approval-gated action rule', () => {
    const s = buildSnapshot(rows, meta, [], '2026-11-01', '2026-11-30');
    const p = buildSystemPrompt(s);
    expect(p).toContain('"spend":175');
    expect(p).toContain('propose_meta_actions');
    expect(p).toContain('must approve');
    expect(p).toContain('never invent numbers');
  });
});

describe('parseAssistantResponse', () => {
  it('joins text blocks and extracts a valid proposal', () => {
    const r = parseAssistantResponse({
      content: [
        { type: 'text', text: 'حملة Prospecting وحشة الأسبوع ده.' },
        { type: 'tool_use', name: 'propose_meta_actions', input: { summary: 'Pause Prospecting', actions: [{ op: 'pause', campaignId: '123', campaignName: 'Prospecting' }] } },
      ],
    });
    expect(r.text).toBe('حملة Prospecting وحشة الأسبوع ده.');
    expect(r.proposal?.summary).toBe('Pause Prospecting');
    expect(r.proposal?.actions).toHaveLength(1);
  });

  it('ignores unknown tools and malformed input', () => {
    const r = parseAssistantResponse({
      content: [
        { type: 'text', text: 'ok' },
        { type: 'tool_use', name: 'delete_everything', input: { actions: [{ op: 'pause' }] } },
        { type: 'tool_use', name: 'propose_meta_actions', input: {} },
      ],
    });
    expect(r.text).toBe('ok');
    expect(r.proposal).toBeNull();
  });

  it('handles a missing content array', () => {
    expect(parseAssistantResponse({})).toEqual({ text: '', proposal: null });
  });
});
