import { useEffect, useState } from 'react';
import { supabaseUrl } from '../../lib/supabase';
import { fmtInt, fmtMoney, fmtPct, fmtRoas } from '../../lib/format';
import { ChannelBadge } from '../../components/ui';
import { useI18n } from '../../i18n';

interface ReportPayload {
  workspace_name: string;
  label: string;
  generated_at: string;
  range: { start: string; end: string };
  kpis: { spend: number; impressions: number; clicks: number; conversions: number; revenue: number; roas: number | null; ctr: number | null; cpa: number | null };
  daily: { date: string; spend: number; revenue: number; conversions: number }[];
  campaigns: { name: string; channel: string; status: string; spend: number; clicks: number; conversions: number; revenue: number; roas: number | null }[];
  creatives: { name: string; channel: string; format: string; spend: number; clicks: number; conversions: number; revenue: number; roas: number | null }[];
  shopify: { orders: number; revenue: number; currency: string; store_roas: number | null } | null;
}

type State = { kind: 'loading' } | { kind: 'error'; code: string } | { kind: 'ready'; report: ReportPayload };

/** Public, view-only client report at /share/<token>. No login: the
 *  unguessable token in the URL is the credential. Print = PDF (browser). */
export default function SharePage({ token }: { token: string }) {
  const { t } = useI18n();
  const [state, setState] = useState<State>({ kind: 'loading' });

  useEffect(() => {
    let cancelled = false;
    fetch(`${supabaseUrl}/functions/v1/shared-report?token=${encodeURIComponent(token)}`)
      .then(async (res) => {
        if (cancelled) return;
        if (!res.ok) setState({ kind: 'error', code: String(res.status) });
        else setState({ kind: 'ready', report: (await res.json()) as ReportPayload });
      })
      .catch(() => !cancelled && setState({ kind: 'error', code: 'network' }));
    return () => {
      cancelled = true;
    };
  }, [token]);

  if (state.kind === 'loading') {
    return <div className="flex min-h-screen items-center justify-center bg-zinc-50 text-sm text-zinc-500 dark:bg-zinc-950 dark:text-zinc-400">{t('common.loading')}</div>;
  }
  if (state.kind === 'error') {
    return (
      <div className="flex min-h-screen flex-col items-center justify-center gap-2 bg-zinc-50 px-6 text-center dark:bg-zinc-950">
        <div className="text-lg font-semibold text-zinc-900 dark:text-zinc-100">{t('share.unavailableTitle')}</div>
        <p className="max-w-md text-sm text-zinc-500 dark:text-zinc-400">{state.code === '410' ? t('share.revoked') : t('share.unavailableBody')}</p>
      </div>
    );
  }

  const r = state.report;
  const kpis: { label: string; value: string }[] = [
    { label: t('share.kpiSpend'), value: fmtMoney(r.kpis.spend) },
    { label: t('share.kpiRevenue'), value: fmtMoney(r.kpis.revenue) },
    { label: t('share.kpiRoas'), value: r.kpis.roas === null ? '—' : fmtRoas(r.kpis.roas) },
    { label: t('share.kpiConversions'), value: fmtInt(r.kpis.conversions) },
    { label: t('share.kpiCpa'), value: r.kpis.cpa === null ? '—' : fmtMoney(r.kpis.cpa) },
    { label: t('share.kpiCtr'), value: r.kpis.ctr === null ? '—' : fmtPct(r.kpis.ctr) },
  ];

  return (
    <div className="min-h-screen bg-zinc-50 pb-16 text-zinc-900 dark:bg-zinc-950 dark:text-zinc-100 print:bg-white">
      <header className="border-b border-zinc-200 bg-white dark:border-zinc-800 dark:bg-zinc-900 print:border-zinc-300">
        <div className="mx-auto flex max-w-4xl flex-wrap items-center gap-3 px-4 py-5">
          <div className="min-w-0 flex-1">
            <div className="truncate text-lg font-bold"><bdi>{r.workspace_name}</bdi></div>
            <div className="text-sm text-zinc-500 dark:text-zinc-400">
              {r.label ? <bdi>{r.label} · </bdi> : null}
              {t('share.period', { start: r.range.start, end: r.range.end })}
            </div>
          </div>
          <button
            type="button"
            onClick={() => window.print()}
            className="rounded-lg bg-zinc-900 px-4 py-2 text-sm font-medium text-white hover:bg-zinc-700 dark:bg-zinc-100 dark:text-zinc-900 print:hidden"
          >
            {t('share.print')}
          </button>
        </div>
      </header>

      <main className="mx-auto max-w-4xl px-4">
        <div className="mt-6 grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
          {kpis.map((k) => (
            <div key={k.label} className="rounded-lg border border-zinc-200 bg-white px-3 py-3 dark:border-zinc-800 dark:bg-zinc-900 print:border-zinc-300">
              <div className="text-xs text-zinc-500 dark:text-zinc-400">{k.label}</div>
              <div className="mt-1 text-lg font-semibold tabular-nums" dir="ltr">{k.value}</div>
            </div>
          ))}
        </div>

        {r.shopify && (
          <div className="mt-4 rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm dark:border-emerald-900 dark:bg-emerald-500/10 print:border-zinc-300 print:bg-white">
            <ChannelBadge channel="shopify" />{' '}
            {t('share.shopifyLine', { orders: fmtInt(r.shopify.orders), revenue: fmtMoney(r.shopify.revenue), roas: r.shopify.store_roas === null ? '—' : fmtRoas(r.shopify.store_roas) })}
          </div>
        )}

        <h2 className="mt-8 text-sm font-semibold uppercase tracking-wide text-zinc-500 dark:text-zinc-400">{t('share.topCampaigns')}</h2>
        <div className="mt-2 overflow-x-auto rounded-lg border border-zinc-200 bg-white dark:border-zinc-800 dark:bg-zinc-900 print:border-zinc-300">
          <table className="min-w-full text-sm">
            <thead>
              <tr className="border-b border-zinc-200 text-start text-xs text-zinc-500 dark:border-zinc-800 dark:text-zinc-400">
                <th className="px-3 py-2 text-start font-medium">{t('share.colCampaign')}</th>
                <th className="px-3 py-2 text-end font-medium">{t('share.kpiSpend')}</th>
                <th className="px-3 py-2 text-end font-medium">{t('share.kpiRevenue')}</th>
                <th className="px-3 py-2 text-end font-medium">{t('share.kpiRoas')}</th>
                <th className="px-3 py-2 text-end font-medium">{t('share.kpiConversions')}</th>
              </tr>
            </thead>
            <tbody>
              {r.campaigns.map((c, i) => (
                <tr key={i} className="border-b border-zinc-100 last:border-0 dark:border-zinc-800">
                  <td className="px-3 py-2">
                    <span className="flex items-center gap-2">
                      <ChannelBadge channel={c.channel as 'meta' | 'tiktok'} />
                      <bdi className="truncate">{c.name}</bdi>
                    </span>
                  </td>
                  <td className="px-3 py-2 text-end tabular-nums" dir="ltr">{fmtMoney(c.spend)}</td>
                  <td className="px-3 py-2 text-end tabular-nums" dir="ltr">{fmtMoney(c.revenue)}</td>
                  <td className="px-3 py-2 text-end tabular-nums" dir="ltr">{c.roas === null ? '—' : fmtRoas(c.roas)}</td>
                  <td className="px-3 py-2 text-end tabular-nums" dir="ltr">{fmtInt(c.conversions)}</td>
                </tr>
              ))}
              {r.campaigns.length === 0 && (
                <tr><td colSpan={5} className="px-3 py-6 text-center text-zinc-500">{t('share.noData')}</td></tr>
              )}
            </tbody>
          </table>
        </div>

        <h2 className="mt-8 text-sm font-semibold uppercase tracking-wide text-zinc-500 dark:text-zinc-400">{t('share.topCreatives')}</h2>
        <div className="mt-2 overflow-x-auto rounded-lg border border-zinc-200 bg-white dark:border-zinc-800 dark:bg-zinc-900 print:border-zinc-300">
          <table className="min-w-full text-sm">
            <thead>
              <tr className="border-b border-zinc-200 text-xs text-zinc-500 dark:border-zinc-800 dark:text-zinc-400">
                <th className="px-3 py-2 text-start font-medium">{t('share.colCreative')}</th>
                <th className="px-3 py-2 text-end font-medium">{t('share.kpiSpend')}</th>
                <th className="px-3 py-2 text-end font-medium">{t('share.kpiRevenue')}</th>
                <th className="px-3 py-2 text-end font-medium">{t('share.kpiRoas')}</th>
                <th className="px-3 py-2 text-end font-medium">{t('share.kpiClicks')}</th>
              </tr>
            </thead>
            <tbody>
              {r.creatives.map((c, i) => (
                <tr key={i} className="border-b border-zinc-100 last:border-0 dark:border-zinc-800">
                  <td className="px-3 py-2">
                    <span className="flex items-center gap-2">
                      <ChannelBadge channel={c.channel as 'meta' | 'tiktok'} />
                      <bdi className="truncate">{c.name}</bdi>
                    </span>
                  </td>
                  <td className="px-3 py-2 text-end tabular-nums" dir="ltr">{fmtMoney(c.spend)}</td>
                  <td className="px-3 py-2 text-end tabular-nums" dir="ltr">{fmtMoney(c.revenue)}</td>
                  <td className="px-3 py-2 text-end tabular-nums" dir="ltr">{c.roas === null ? '—' : fmtRoas(c.roas)}</td>
                  <td className="px-3 py-2 text-end tabular-nums" dir="ltr">{fmtInt(c.clicks)}</td>
                </tr>
              ))}
              {r.creatives.length === 0 && (
                <tr><td colSpan={5} className="px-3 py-6 text-center text-zinc-500">{t('share.noData')}</td></tr>
              )}
            </tbody>
          </table>
        </div>

        <p className="mt-8 text-center text-xs text-zinc-400 dark:text-zinc-500">
          {t('share.footer', { date: new Date(r.generated_at).toLocaleString() })}
        </p>
      </main>
    </div>
  );
}
