import { useCallback, useEffect, useState } from 'react';
import { Card, cx } from './ui';
import { primaryBtn } from './Gates';
import { supabase } from '../lib/supabase';
import { useSession } from '../state/SessionContext';
import { useI18n } from '../i18n';
import { formatDateTime } from '../lib/dates';

interface ReportLink {
  id: string;
  token: string;
  label: string;
  created_at: string;
  expires_at: string | null;
  revoked_at: string | null;
}

/** "Client reports" card in Settings: create, copy and revoke view-only
 *  share links. Growth plan and above; editors manage, viewers only see. */
export default function ReportLinksCard() {
  const { t } = useI18n();
  const { workspace, role, entitlements: ent, mode } = useSession();
  const live = mode === 'live' && !!supabase;
  const canEdit = role === 'owner' || role === 'admin';

  const [links, setLinks] = useState<ReportLink[]>([]);
  const [label, setLabel] = useState('');
  const [days, setDays] = useState<'30' | '90' | 'never'>('30');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState<string | null>(null);

  const load = useCallback(async () => {
    if (!live || !workspace) return;
    const { data } = await supabase!
      .from('report_links')
      .select('id, token, label, created_at, expires_at, revoked_at')
      .eq('workspace_id', workspace.id)
      .order('created_at', { ascending: false });
    setLinks((data as ReportLink[] | null) ?? []);
  }, [live, workspace]);

  useEffect(() => {
    void load();
  }, [load]);

  if (!ent.features.has('client_reports')) return null;

  const create = async () => {
    if (!live || !workspace || !canEdit) return;
    setBusy(true);
    setError(null);
    const expires_at = days === 'never' ? null : new Date(Date.now() + Number(days) * 86400000).toISOString();
    const { error } = await supabase!.from('report_links').insert({ workspace_id: workspace.id, label: label.trim(), expires_at });
    setBusy(false);
    if (error) setError(error.message);
    else setLabel('');
    await load();
  };

  const revoke = async (id: string) => {
    if (!live || !canEdit) return;
    setBusy(true);
    const { error } = await supabase!.from('report_links').update({ revoked_at: new Date().toISOString() }).eq('id', id);
    setBusy(false);
    if (error) setError(error.message);
    await load();
  };

  const copy = async (link: ReportLink) => {
    const url = `${window.location.origin}/share/${link.token}`;
    try {
      await navigator.clipboard.writeText(url);
      setCopied(link.id);
      window.setTimeout(() => setCopied(null), 2000);
    } catch {
      window.prompt(t('settings.reportsCopyManual'), url);
    }
  };

  return (
    <Card className="mt-4" title={t('settings.reportsTitle')}>
      <p className="px-4 pt-3 text-xs text-zinc-500 dark:text-zinc-400">{t('settings.reportsBody')}</p>
      {links.length > 0 && (
        <ul className="mt-2 divide-y divide-zinc-100 dark:divide-zinc-800">
          {links.map((l) => {
            const expired = l.expires_at !== null && new Date(l.expires_at) < new Date();
            const dead = !!l.revoked_at || expired;
            return (
              <li key={l.id} className="flex flex-wrap items-center gap-3 px-4 py-3">
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm font-medium"><bdi>{l.label || t('settings.reportsUntitled')}</bdi></span>
                  <span className="block text-xs text-zinc-500 dark:text-zinc-400">
                    {l.revoked_at
                      ? t('settings.reportsRevoked')
                      : expired
                        ? t('settings.reportsExpired')
                        : l.expires_at
                          ? t('settings.reportsExpires', { date: formatDateTime(l.expires_at, true) })
                          : t('settings.reportsNoExpiry')}
                  </span>
                </span>
                {!dead && (
                  <>
                    <button
                      type="button"
                      onClick={() => void copy(l)}
                      className="rounded-lg border border-zinc-300 px-3 py-1.5 text-xs font-medium hover:bg-zinc-100 disabled:opacity-40 dark:border-zinc-700 dark:hover:bg-zinc-800"
                      disabled={busy}
                    >
                      {copied === l.id ? t('settings.reportsCopied') : t('settings.reportsCopy')}
                    </button>
                    {canEdit && (
                      <button
                        type="button"
                        onClick={() => void revoke(l.id)}
                        className="rounded-lg border border-red-200 px-3 py-1.5 text-xs font-medium text-red-600 hover:bg-red-50 disabled:opacity-40 dark:border-red-900 dark:hover:bg-red-500/10"
                        disabled={busy}
                      >
                        {t('settings.reportsRevoke')}
                      </button>
                    )}
                  </>
                )}
              </li>
            );
          })}
        </ul>
      )}
      {canEdit && live && (
        <div className="flex flex-wrap items-center gap-2 border-t border-zinc-100 px-4 py-3 dark:border-zinc-800">
          <input
            type="text"
            value={label}
            onChange={(e) => setLabel(e.target.value)}
            placeholder={t('settings.reportsLabelPlaceholder')}
            className="w-56 rounded-lg border border-zinc-300 bg-transparent px-3 py-2 text-sm dark:border-zinc-700"
          />
          <select
            value={days}
            onChange={(e) => setDays(e.target.value as '30' | '90' | 'never')}
            className="rounded-lg border border-zinc-300 bg-transparent px-3 py-2 text-sm dark:border-zinc-700"
          >
            <option value="30">{t('settings.reports30d')}</option>
            <option value="90">{t('settings.reports90d')}</option>
            <option value="never">{t('settings.reportsNever')}</option>
          </select>
          <button type="button" onClick={() => void create()} disabled={busy} className={cx(primaryBtn, 'disabled:cursor-not-allowed disabled:opacity-50')}>
            {t('settings.reportsCreate')}
          </button>
        </div>
      )}
      {error && <div className="border-t border-zinc-100 px-4 py-3 text-sm text-red-600 dark:border-zinc-800">{t('common.error', { message: error })}</div>}
    </Card>
  );
}
