import { useMemo, useState } from 'react';
import { Line, LineChart, ResponsiveContainer, YAxis } from 'recharts';
import { Card, ChannelBadge, Delta, EmptyState, PageHeader, RangePicker, Select, cx, healthText } from '../components/ui';
import { IconPlay } from '../components/icons';
import { useLoadedApp } from '../state/AppContext';
import { useI18n } from '../i18n';
import { aggregate, filterRange, groupBy, pctChange, previousRange, rangeEnding, safeDiv, type Totals } from '../lib/metrics';
import { leaderScore, rankBy, totalsById, videoStatsById, type LeaderboardMetric } from '../lib/compare';
import { addDays } from '../lib/dates';
import { fmtMoney, fmtMoney2, fmtPct, fmtRoas, fmtSignedPct } from '../lib/format';
import { detectFatigue, type FatigueStatus } from '../rules/fatigue';
import { metricHealth } from '../rules/health';
import { targetFor } from '../rules/types';
import type { Channel, Creative } from '../data/types';

const FATIGUE: Record<FatigueStatus, { cls: string }> = {
  poor: { cls: 'bg-zinc-900 text-white dark:bg-zinc-100 dark:text-zinc-900' },
  fatigued: { cls: 'bg-red-600 text-white' },
  watch: { cls: 'bg-amber-400 text-amber-950' },
  healthy: { cls: 'bg-emerald-600 text-white' },
  insufficient: { cls: 'bg-zinc-600 text-white' },
};

type SortKey = 'spend' | 'cpa' | 'ctr' | 'hook' | 'fatigue';
const FATIGUE_RANK: Record<FatigueStatus, number> = { poor: 0, fatigued: 1, watch: 2, healthy: 3, insufficient: 4 };

function Tile({ c }: { c: Creative }) {
  return (
    <div
      className="relative aspect-[4/3] overflow-hidden rounded-t-xl"
      style={{ background: `linear-gradient(135deg, ${c.color} 0%, ${c.color}cc 45%, #0b0b0f 140%)` }}
      aria-hidden
    >
      <div className="absolute inset-0 opacity-25 [background-image:radial-gradient(circle_at_20%_20%,#fff_0,transparent_45%)]" />
      <span className="absolute start-3 top-3 rounded bg-black/35 px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-white backdrop-blur">
        {c.format}
      </span>
      {c.format === 'video' && (
        <span className="absolute end-3 top-3 flex h-7 w-7 items-center justify-center rounded-full bg-white/85 text-zinc-900">
          <IconPlay width={14} height={14} />
        </span>
      )}
      <p className="absolute inset-x-3 bottom-3 line-clamp-2 text-[15px] font-semibold leading-snug text-white drop-shadow">{c.headline}</p>
    </div>
  );
}

export default function Creatives() {
  const { data, rangeDays, targets, theme } = useLoadedApp();
  const { t: tr } = useI18n();
  const t = tr;
  const [channel, setChannel] = useState<'all' | Channel>('all');
  const [fatigue, setFatigue] = useState<'all' | FatigueStatus>('all');
  const [sort, setSort] = useState<SortKey>('fatigue');
  const [board, setBoard] = useState<LeaderboardMetric>('roas');

  const cards = useMemo(() => {
    const range = rangeEnding(data.asOf, rangeDays);
    const rowsBy = groupBy(data.creativeDaily, (r) => r.creativeId);
    const campaigns = new Map(data.campaigns.map((c) => [c.id, c]));
    const sparkStart = addDays(data.asOf, -20);
    return data.creatives.map((c) => {
      const all = rowsBy[c.id] ?? [];
      const inRange = filterRange(all, range);
      const t = aggregate(inRange);
      const views = inRange.reduce((s, r) => s + r.videoViews3s, 0);
      const campaign = campaigns.get(c.campaignId)!;
      // CTR and frequency indexed to their first day (=100) so both share one scale
      const recent = all.filter((r) => r.date >= sparkStart);
      const ctr0 = safeDiv(recent[0]?.clicks ?? 0, recent[0]?.impressions ?? 0);
      const freq0 = recent[0]?.frequency ?? 0;
      const spark = recent.map((r) => ({
        date: r.date,
        ctr: safeDiv(safeDiv(r.clicks, r.impressions), ctr0) * 100,
        freq: safeDiv(r.frequency, freq0) * 100,
      }));
      return {
        creative: c,
        campaign,
        totals: t,
        hookRate: c.format === 'video' ? safeDiv(views, t.impressions) : null,
        // CPA-based "poor" only for conversion campaigns, never awareness/traffic.
        fatigue: detectFatigue(all, data.asOf, undefined, campaign.objective === 'SALES' || campaign.objective === 'LEADS' ? targetFor(targets, campaign.accountId) : undefined),
        target: targetFor(targets, campaign.accountId),
        spark,
      };
    });
  }, [data, rangeDays, targets]);

  const shown = useMemo(() => {
    const list = cards.filter(
      (c) => (channel === 'all' || c.creative.channel === channel) && (fatigue === 'all' || c.fatigue.status === fatigue) && c.totals.spend > 0,
    );
    const key = (c: (typeof cards)[number]): number => {
      switch (sort) {
        case 'spend':
          return -c.totals.spend;
        case 'cpa':
          return c.totals.conversions ? c.totals.cpa : Infinity;
        case 'ctr':
          return -c.totals.ctr;
        case 'hook':
          return -(c.hookRate ?? -1);
        case 'fatigue':
          return FATIGUE_RANK[c.fatigue.status] * 1e9 - c.totals.spend;
      }
    };
    return list.sort((a, b) => key(a) - key(b));
  }, [cards, channel, fatigue, sort]);

  // Top-creatives leaderboard over the same period; deltas vs the previous
  // equally long period. Respects the channel filter, not the fatigue filter.
  const leaderboard = useMemo(() => {
    const range = rangeEnding(data.asOf, rangeDays);
    const prev = previousRange(range, rangeDays);
    const prevTotals = totalsById(data.creativeDaily, prev, (r) => r.creativeId);
    const prevVideo = videoStatsById(data.creativeDaily, prev);
    const eligible = cards.filter((c) => channel === 'all' || c.creative.channel === channel);
    const ranked = rankBy(eligible, (c) => leaderScore(board, c), { tie: (c) => c.totals.spend, limit: 5 });
    // Raw metric value (un-negated CPA) for display and % change.
    const rawOf = (totals: Totals, hookRate: number | null): number | null => {
      switch (board) {
        case 'roas':
          return totals.spend > 0 && totals.revenue > 0 ? totals.roas : null;
        case 'ctr':
          return totals.impressions > 0 ? totals.ctr : null;
        case 'hook':
          return hookRate;
        case 'cpa':
          return totals.conversions > 0 ? totals.cpa : null;
      }
    };
    const prevRaw = (creativeId: string): number | null => {
      if (board === 'hook') {
        const v = prevVideo.get(creativeId);
        return v && v.impressions > 0 && v.views > 0 ? v.views / v.impressions : null;
      }
      const p = prevTotals.get(creativeId);
      return p ? rawOf(p, null) : null;
    };
    return ranked.map((r) => ({
      ...r,
      delta: pctChange(rawOf(r.item.totals, r.item.hookRate) ?? NaN, prevRaw(r.item.creative.id) ?? 0),
    }));
  }, [cards, channel, board, data, rangeDays]);

  const counts = cards.reduce<Record<string, number>>((acc, c) => ((acc[c.fatigue.status] = (acc[c.fatigue.status] ?? 0) + 1), acc), {});
  const lineColor = theme === 'dark' ? '#9085e9' : '#6250d6';
  const freqColor = theme === 'dark' ? '#8b8b86' : '#9a9a96';

  return (
    <>
      <PageHeader
        title={t('creatives.title')}
        subtitle={`${t('creatives.subtitle', { n: cards.filter((c) => c.totals.spend > 0).length, days: rangeDays })} · ${t('fatigue.poor')} ${counts.poor ?? 0} · ${t('fatigue.fatigued')} ${counts.fatigued ?? 0} · ${t('fatigue.watch')} ${counts.watch ?? 0}`}
        actions={<RangePicker />}
      />

      <Card
        title={t('creatives.board.title')}
        className="mb-4"
        action={
          <Select
            label={t('creatives.board.rankBy')}
            value={board}
            onChange={setBoard}
            options={[
              { value: 'roas', label: t('creatives.board.roas') },
              { value: 'ctr', label: t('creatives.board.ctr') },
              { value: 'hook', label: t('creatives.board.hook') },
              { value: 'cpa', label: t('creatives.board.cpa') },
            ]}
          />
        }
      >
        {leaderboard.length === 0 ? (
          <EmptyState>{t('creatives.board.empty')}</EmptyState>
        ) : (
          <ol className="divide-y divide-zinc-100 dark:divide-zinc-800">
            {leaderboard.map(({ item, rank, delta }) => {
              const scoreText =
                board === 'roas'
                  ? fmtRoas(item.totals.roas)
                  : board === 'cpa'
                    ? fmtMoney2(item.totals.cpa)
                    : board === 'hook'
                      ? fmtPct(item.hookRate ?? 0, 1)
                      : fmtPct(item.totals.ctr);
              return (
                <li key={item.creative.id} className="flex items-center gap-3 py-2.5">
                  <span
                    className={cx(
                      'flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-xs font-bold tabular-nums',
                      rank === 1
                        ? 'bg-brand-600 text-white dark:bg-brand-500'
                        : 'bg-zinc-100 text-zinc-600 dark:bg-zinc-800 dark:text-zinc-300',
                    )}
                    aria-label={`#${rank}`}
                  >
                    {rank}
                  </span>
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-sm font-medium" title={item.creative.name}>
                      <bdi>{item.creative.name}</bdi>
                    </div>
                    <div className="mt-0.5 flex items-center gap-2">
                      <ChannelBadge channel={item.creative.channel} />
                      <span className="truncate text-[11px] text-zinc-400" title={item.campaign.name}>
                        <bdi>{item.campaign.name}</bdi>
                      </span>
                    </div>
                  </div>
                  <Delta value={delta} goodWhenUp={board !== 'cpa'} />
                  <span className="w-16 text-end text-sm font-semibold tabular-nums">{scoreText}</span>
                </li>
              );
            })}
          </ol>
        )}
      </Card>

      <div className="mb-4 flex flex-wrap items-center gap-2">
        <Select
          label={t('common.channel')}
          value={channel}
          onChange={setChannel}
          options={[
            { value: 'all', label: t('common.allChannels') },
            { value: 'meta', label: 'Meta' },
            { value: 'google', label: 'Google' },
            { value: 'tiktok', label: 'TikTok' },
          ]}
        />
        <Select
          label={t('creatives.anyFatigue')}
          value={fatigue}
          onChange={setFatigue}
          options={[
            { value: 'all', label: t('creatives.anyFatigue') },
            { value: 'poor', label: t('fatigue.poor') },
            { value: 'fatigued', label: t('fatigue.fatigued') },
            { value: 'watch', label: t('fatigue.watch') },
            { value: 'healthy', label: t('fatigue.healthy') },
          ]}
        />
        <Select
          label={t('creatives.sortBy')}
          value={sort}
          onChange={setSort}
          options={[
            { value: 'fatigue', label: t('creatives.sort.fatigue') },
            { value: 'spend', label: t('creatives.sort.spend') },
            { value: 'cpa', label: t('creatives.sort.cpa') },
            { value: 'ctr', label: t('creatives.sort.ctr') },
            { value: 'hook', label: t('creatives.sort.hook') },
          ]}
        />
      </div>

      {shown.length === 0 ? (
        <Card>
          <EmptyState>{t('common.noMatch')}</EmptyState>
        </Card>
      ) : (
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3 2xl:grid-cols-4">
          {shown.map(({ creative: c, campaign, totals: t, hookRate, fatigue: f, target, spark }) => (
            <Card key={c.id} className="flex flex-col overflow-hidden">
              <div className="relative">
                <Tile c={c} />
                <span className={cx('absolute bottom-3 end-3 rounded-full px-2 py-0.5 text-[11px] font-semibold shadow', FATIGUE[f.status].cls)}>
                  {tr(`fatigue.${f.status}`)}
                </span>
              </div>
              <div className="flex flex-1 flex-col p-4">
                <div className="truncate text-sm font-semibold" title={c.name}>
                  <bdi>{c.name}</bdi>
                </div>
                <div className="mt-0.5 flex min-w-0 items-center gap-2">
                  <ChannelBadge channel={c.channel} />
                  <span className="truncate text-[11px] text-zinc-400" title={campaign.name}>
                    <bdi>{campaign.name}</bdi>
                  </span>
                </div>

                <dl className="mt-3 grid grid-cols-3 gap-2 text-center">
                  <div className="rounded-lg bg-zinc-50 py-2 dark:bg-zinc-800/60">
                    <dt className="text-[10px] uppercase tracking-wide text-zinc-500 dark:text-zinc-400">{tr('creatives.hook')}</dt>
                    <dd className="text-sm font-semibold tabular-nums">{hookRate === null ? '-' : fmtPct(hookRate, 1)}</dd>
                  </div>
                  <div className="rounded-lg bg-zinc-50 py-2 dark:bg-zinc-800/60">
                    <dt className="text-[10px] uppercase tracking-wide text-zinc-500 dark:text-zinc-400">CTR</dt>
                    <dd className="text-sm font-semibold tabular-nums">{fmtPct(t.ctr)}</dd>
                  </div>
                  <div className="rounded-lg bg-zinc-50 py-2 dark:bg-zinc-800/60">
                    <dt className="text-[10px] uppercase tracking-wide text-zinc-500 dark:text-zinc-400">CPA</dt>
                    <dd className={cx('text-sm font-semibold tabular-nums', healthText(metricHealth(t.cpa, target.targetCpa, false)))}>
                      {t.conversions ? fmtMoney2(t.cpa) : '-'}
                    </dd>
                  </div>
                </dl>

                <div className="mt-3 flex items-center justify-between text-xs text-zinc-500 dark:text-zinc-400">
                  <span>{tr('common.spend')} {fmtMoney(t.spend)}</span>
                  <span>{tr('creatives.freq', { v: f.recentFrequency > 0 ? f.recentFrequency.toFixed(1) : '-' })}</span>
                </div>

                <div className="mt-2 h-12" aria-label="CTR (solid) and frequency (dashed), indexed to 21 days ago" role="img" dir="ltr">
                  <ResponsiveContainer width="100%" height="100%">
                    <LineChart data={spark} margin={{ top: 4, right: 2, bottom: 4, left: 2 }}>
                      <YAxis hide domain={['dataMin - 5', 'dataMax + 5']} />
                      <Line type="monotone" dataKey="freq" stroke={freqColor} strokeWidth={1.5} strokeDasharray="3 3" dot={false} isAnimationActive={false} />
                      <Line type="monotone" dataKey="ctr" stroke={lineColor} strokeWidth={2} dot={false} isAnimationActive={false} />
                    </LineChart>
                  </ResponsiveContainer>
                </div>
                <div className="mt-1 flex justify-between text-[11px] tabular-nums">
                  <span className="text-zinc-500 dark:text-zinc-400">
                    <span className="me-1 inline-block h-0.5 w-3 align-middle" style={{ background: lineColor }} />
                    {tr('creatives.ctrWow')}{' '}
                    <span className={f.ctrChange <= -0.15 ? 'font-semibold text-red-600 dark:text-red-400' : 'text-zinc-700 dark:text-zinc-300'}>
                      {fmtSignedPct(f.ctrChange, 0)}
                    </span>
                  </span>
                  <span className="text-zinc-500 dark:text-zinc-400">
                    <span className="me-1 inline-block w-3 border-t-2 border-dashed align-middle" style={{ borderColor: freqColor }} />
                    {tr('creatives.freqWow')}{' '}
                    <span className={f.frequencyChange >= 0.15 ? 'font-semibold text-red-600 dark:text-red-400' : 'text-zinc-700 dark:text-zinc-300'}>
                      {fmtSignedPct(f.frequencyChange, 0)}
                    </span>
                  </span>
                </div>
              </div>
            </Card>
          ))}
        </div>
      )}
    </>
  );
}
