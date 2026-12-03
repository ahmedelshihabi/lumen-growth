import { useCallback, useEffect, useRef, useState } from 'react';
import { PageHeader, cx } from '../components/ui';
import { primaryBtn } from '../components/Gates';
import { supabase } from '../lib/supabase';
import { useSession } from '../state/SessionContext';
import { useI18n } from '../i18n';

interface ChatMessage {
  id: number;
  role: 'user' | 'assistant';
  content: string;
  action: { summary: string; actions: { op: 'pause' | 'activate' | 'set_daily_budget'; campaignId: string; campaignName?: string; to?: number }[] } | null;
  action_status: 'pending' | 'applied' | 'rejected' | null;
}

interface Thread {
  id: string;
  title: string;
  created_at: string;
}

/** AI chat (/app/chat). The assistant answers from the live 30-day snapshot;
 *  proposed Meta changes render as a card and only execute on Approve, which
 *  calls the existing meta-apply function (editor role + guard rails there). */
export default function ChatPage() {
  const { t } = useI18n();
  const { workspace, role, mode } = useSession();
  const live = mode === 'live' && !!supabase && !!workspace;
  const canEdit = role === 'owner' || role === 'admin';

  const [threads, setThreads] = useState<Thread[]>([]);
  const [threadId, setThreadId] = useState<string | null>(null);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [input, setInput] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const bottomRef = useRef<HTMLDivElement>(null);

  const loadThreads = useCallback(async () => {
    if (!live) return;
    const { data } = await supabase!.from('chat_threads').select('id, title, created_at').eq('workspace_id', workspace!.id).order('created_at', { ascending: false }).limit(20);
    setThreads((data as Thread[] | null) ?? []);
  }, [live, workspace]);

  const loadMessages = useCallback(
    async (tid: string) => {
      if (!live) return;
      const { data } = await supabase!.from('chat_messages').select('id, role, content, action, action_status').eq('thread_id', tid).order('id');
      setMessages((data as ChatMessage[] | null) ?? []);
    },
    [live],
  );

  useEffect(() => {
    void loadThreads();
  }, [loadThreads]);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages]);

  const openThread = (tid: string) => {
    setThreadId(tid);
    void loadMessages(tid);
  };

  const newChat = () => {
    setThreadId(null);
    setMessages([]);
    setError(null);
  };

  const send = async () => {
    const text = input.trim();
    if (!text || busy) return;
    if (!live) {
      setError(t('chat.demoNote'));
      return;
    }
    setBusy(true);
    setError(null);
    setInput('');
    const optimistic: ChatMessage = { id: Date.now(), role: 'user', content: text, action: null, action_status: null };
    setMessages((m) => [...m, optimistic]);
    const { data, error: err } = await supabase!.functions.invoke('ai-chat', {
      body: { workspace_id: workspace!.id, thread_id: threadId ?? undefined, message: text },
    });
    setBusy(false);
    if (err) {
      setError(err.message);
      return;
    }
    if (!threadId && data?.thread_id) {
      setThreadId(data.thread_id as string);
      void loadThreads();
    }
    if (data?.message) setMessages((m) => [...m, data.message as ChatMessage]);
  };

  const decide = async (msg: ChatMessage, approve: boolean) => {
    if (!live || !msg.action) return;
    setBusy(true);
    setError(null);
    let status: 'applied' | 'rejected' = 'rejected';
    if (approve) {
      const { error: err } = await supabase!.functions.invoke('meta-apply', {
        body: { action: 'apply', workspace_id: workspace!.id, rec_key: `chat-${msg.id}`, actions: msg.action.actions },
      });
      if (err) {
        setBusy(false);
        setError(err.message);
        return;
      }
      status = 'applied';
    }
    await supabase!.from('chat_messages').update({ action_status: status }).eq('id', msg.id);
    setMessages((ms) => ms.map((m) => (m.id === msg.id ? { ...m, action_status: status } : m)));
    setBusy(false);
  };

  const opLabel = (op: string) => t(op === 'pause' ? 'chat.opPause' : op === 'activate' ? 'chat.opActivate' : 'chat.opBudget');

  return (
    <>
      <PageHeader title={t('chat.title')} subtitle={t('chat.subtitle')} />
      <div className="flex gap-4">
        {threads.length > 0 && (
          <aside className="hidden w-52 shrink-0 md:block">
            <button type="button" onClick={newChat} className={cx(primaryBtn, 'mb-3 w-full')}>
              {t('chat.new')}
            </button>
            <ul className="space-y-1">
              {threads.map((th) => (
                <li key={th.id}>
                  <button
                    type="button"
                    onClick={() => openThread(th.id)}
                    className={cx(
                      'w-full truncate rounded-lg px-3 py-2 text-start text-sm hover:bg-zinc-100 dark:hover:bg-zinc-800',
                      th.id === threadId && 'bg-zinc-100 font-medium dark:bg-zinc-800',
                    )}
                  >
                    <bdi>{th.title || t('chat.untitled')}</bdi>
                  </button>
                </li>
              ))}
            </ul>
          </aside>
        )}

        <div className="flex min-h-[60vh] flex-1 flex-col rounded-xl border border-zinc-200 bg-white dark:border-zinc-800 dark:bg-zinc-900">
          <div className="flex-1 space-y-4 overflow-y-auto px-4 py-4">
            {messages.length === 0 && <p className="py-10 text-center text-sm text-zinc-500 dark:text-zinc-400">{t('chat.empty')}</p>}
            {messages.map((m) => (
              <div key={m.id} className={cx('flex', m.role === 'user' ? 'justify-end' : 'justify-start')}>
                <div
                  className={cx(
                    'max-w-[85%] rounded-2xl px-4 py-3 text-sm',
                    m.role === 'user' ? 'bg-brand-600 text-white' : 'bg-zinc-100 text-zinc-900 dark:bg-zinc-800 dark:text-zinc-100',
                  )}
                >
                  {m.content && <p className="whitespace-pre-wrap">{m.content}</p>}
                  {m.action && (
                    <div className={cx('mt-2 rounded-lg border px-3 py-2', m.role === 'user' ? 'border-white/30' : 'border-zinc-300 dark:border-zinc-700')}>
                      <div className="text-xs font-medium">{m.action.summary}</div>
                      <ul className="mt-1 space-y-0.5 text-xs">
                        {m.action.actions.map((a, i) => (
                          <li key={i} dir="ltr" className="tabular-nums">
                            {opLabel(a.op)} · {a.campaignName ?? a.campaignId}
                            {a.op === 'set_daily_budget' ? ` -> ${a.to}/day` : ''}
                          </li>
                        ))}
                      </ul>
                      {m.action_status === 'pending' && canEdit && (
                        <div className="mt-2 flex gap-2">
                          <button
                            type="button"
                            onClick={() => void decide(m, true)}
                            disabled={busy}
                            className="rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-emerald-500 disabled:opacity-50"
                          >
                            {t('chat.approve')}
                          </button>
                          <button
                            type="button"
                            onClick={() => void decide(m, false)}
                            disabled={busy}
                            className="rounded-lg border border-zinc-300 px-3 py-1.5 text-xs font-medium hover:bg-zinc-100 disabled:opacity-50 dark:border-zinc-600 dark:hover:bg-zinc-700"
                          >
                            {t('chat.reject')}
                          </button>
                        </div>
                      )}
                      {m.action_status === 'pending' && !canEdit && <div className="mt-2 text-xs text-zinc-500">{t('chat.viewerCantApprove')}</div>}
                      {m.action_status === 'applied' && <div className="mt-2 text-xs font-medium text-emerald-600">{t('chat.applied')}</div>}
                      {m.action_status === 'rejected' && <div className="mt-2 text-xs text-zinc-500">{t('chat.rejected')}</div>}
                    </div>
                  )}
                </div>
              </div>
            ))}
            {busy && <div className="text-sm text-zinc-400">{t('chat.thinking')}</div>}
            <div ref={bottomRef} />
          </div>

          {error && <div className="border-t border-zinc-100 px-4 py-2 text-sm text-red-600 dark:border-zinc-800">{error}</div>}
          <form
            className="flex gap-2 border-t border-zinc-100 px-4 py-3 dark:border-zinc-800"
            onSubmit={(e) => {
              e.preventDefault();
              void send();
            }}
          >
            <input
              type="text"
              value={input}
              onChange={(e) => setInput(e.target.value)}
              placeholder={t('chat.placeholder')}
              className="min-w-0 flex-1 rounded-lg border border-zinc-300 bg-transparent px-3 py-2 text-sm dark:border-zinc-700"
              maxLength={2000}
            />
            <button type="submit" disabled={busy || !input.trim()} className={cx(primaryBtn, 'disabled:cursor-not-allowed disabled:opacity-50')}>
              {t('chat.send')}
            </button>
          </form>
        </div>
      </div>
    </>
  );
}
