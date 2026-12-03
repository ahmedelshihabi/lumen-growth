// POST (user JWT, any workspace member, plan feature ai_chat):
//   { workspace_id?, thread_id?, message }
// -> { thread_id, message: { id, role, content, action, action_status } }
//
// Builds a 30-day data snapshot, asks the model, stores the reply. When the
// model proposes Meta changes they are stored as a pending action on the
// assistant message - nothing touches Meta until the user approves in the UI,
// which calls meta-apply (editor role + guard rails re-checked there).
//
// VERIFY: Anthropic messages API request/response shape (docs are JS-rendered).
import { HttpError, adminClient, env, json, loadSubscription, readJson, requireUser, resolveWorkspace, serve } from '../_shared/http.ts';
import { isSubscriptionActive } from '../_shared/period.ts';
import { lastNDaysRange } from '../_shared/meta.ts';
import { validateActions } from '../_shared/meta-apply.ts';
import { buildSnapshot, buildSystemPrompt, parseAssistantResponse } from '../_shared/ai-context.ts';

const MAX_HISTORY = 20;
const MODEL = Deno.env.get('AI_MODEL') ?? 'claude-sonnet-4-5';

const PROPOSE_TOOL = {
  name: 'propose_meta_actions',
  description:
    'Propose up to two changes on Meta campaigns (pause, activate, set daily budget). The user must approve before anything executes. campaignId must be a Meta campaign id from the snapshot.',
  input_schema: {
    type: 'object',
    properties: {
      summary: { type: 'string', description: 'One-line summary of the proposed change, in the user language.' },
      actions: {
        type: 'array',
        maxItems: 2,
        items: {
          type: 'object',
          properties: {
            op: { type: 'string', enum: ['pause', 'activate', 'set_daily_budget'] },
            campaignId: { type: 'string', description: 'Numeric Meta campaign id.' },
            campaignName: { type: 'string' },
            to: { type: 'number', description: 'New daily budget (major units) for set_daily_budget.' },
          },
          required: ['op', 'campaignId'],
        },
      },
    },
    required: ['summary', 'actions'],
  },
};

serve(async (req) => {
  if (req.method !== 'POST') throw new HttpError(405, 'method_not_allowed');
  const admin = adminClient();
  const user = await requireUser(req, admin);
  const body = await readJson<{ workspace_id?: string; thread_id?: string; message?: string }>(req);
  const message = (body.message ?? '').trim();
  if (!message || message.length > 2000) throw new HttpError(400, 'invalid_message');

  const { workspaceId } = await resolveWorkspace(admin, user.id, body.workspace_id);
  const sub = await loadSubscription(admin, workspaceId);
  if (!sub || !isSubscriptionActive(sub.status, sub.current_period_end ? new Date(sub.current_period_end) : null, new Date())) {
    throw new HttpError(402, 'subscription_inactive');
  }
  if (!sub.plans.features.includes('ai_chat')) throw new HttpError(403, 'plan_upgrade_required', 'AI chat needs the Growth plan or above.');

  // Thread: reuse the given one (must belong to this workspace) or create it.
  let threadId = body.thread_id ?? null;
  if (threadId) {
    const { data: t } = await admin.from('chat_threads').select('id').eq('id', threadId).eq('workspace_id', workspaceId).maybeSingle();
    if (!t) throw new HttpError(404, 'thread_not_found');
  } else {
    const { data: t, error } = await admin
      .from('chat_threads')
      .insert({ workspace_id: workspaceId, created_by: user.id, title: message.slice(0, 80) })
      .select('id')
      .single();
    if (error) throw error;
    threadId = t.id as string;
  }

  const { error: insErr } = await admin.from('chat_messages').insert({ thread_id: threadId, role: 'user', content: message });
  if (insErr) throw insErr;

  // History + data snapshot in parallel.
  const { since, until } = lastNDaysRange(new Date(), 30);
  const [history, insightRows, campaignMeta, orders] = await Promise.all([
    admin.from('chat_messages').select('role, content').eq('thread_id', threadId).is('action', null).order('id', { ascending: false }).limit(MAX_HISTORY),
    admin
      .from('insights_daily')
      .select('channel, campaign_id, spend, revenue, conversions')
      .eq('workspace_id', workspaceId)
      .eq('level', 'campaign')
      .gte('date', since)
      .lte('date', until),
    admin.from('campaigns').select('meta_campaign_id, channel, name, status, daily_budget').eq('workspace_id', workspaceId),
    admin.from('shopify_orders').select('total_price, cancelled_at, test').eq('workspace_id', workspaceId).gte('ordered_at', new Date(`${since}T00:00:00Z`).toISOString()),
  ]);
  for (const r of [insightRows, campaignMeta, orders]) if (r.error) throw r.error;

  const snapshot = buildSnapshot(insightRows.data ?? [], campaignMeta.data ?? [], orders.data ?? [], since, until);
  const messages = (history.data ?? [])
    .reverse()
    .filter((m) => (m.content as string).trim())
    .map((m) => ({ role: m.role as 'user' | 'assistant', content: m.content as string }));

  // VERIFY: POST https://api.anthropic.com/v1/messages, headers x-api-key +
  // anthropic-version; response content[] of text/tool_use blocks.
  const apiKey = env('ANTHROPIC_API_KEY');
  const res = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-api-key': apiKey, 'anthropic-version': '2023-06-01' },
    body: JSON.stringify({ model: MODEL, max_tokens: 1024, system: buildSystemPrompt(snapshot), tools: [PROPOSE_TOOL], messages }),
  });
  if (!res.ok) throw new HttpError(502, 'ai_upstream', `AI provider error (${res.status}).`);
  const reply = parseAssistantResponse(await res.json());
  if (!reply.text && !reply.proposal) throw new HttpError(502, 'ai_empty', 'The AI returned an empty reply.');

  // A proposal must pass the same validation meta-apply enforces; otherwise
  // degrade to a plain text answer.
  const proposal = reply.proposal && validateActions(reply.proposal.actions) ? reply.proposal : null;

  const { data: saved, error: saveErr } = await admin
    .from('chat_messages')
    .insert({
      thread_id: threadId,
      role: 'assistant',
      content: reply.text,
      action: proposal ? { summary: proposal.summary, actions: proposal.actions } : null,
      action_status: proposal ? 'pending' : null,
    })
    .select('id, role, content, action, action_status')
    .single();
  if (saveErr) throw saveErr;

  return json({ thread_id: threadId, message: saved });
});
