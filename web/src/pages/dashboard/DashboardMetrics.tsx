import { ArrowDownUp, ArrowUpRight, Server, Users } from 'lucide-react';
import { lazy, Suspense } from 'react';
import { MONITORING_RANGES, type MonitoringRange } from '@/api/monitoring';
import type { DashboardTrends } from '@/api/types';
import { SegmentedControl } from '@/components/common/SegmentedControl';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';

import { MetricValue } from '@/components/common/MetricValue';
import { isMetricPresent } from '@/components/common/metric';

import { Skeleton } from '@/components/ui/skeleton';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { formatNumber, splitBytes } from '@/lib/format';
import { cn } from '@/lib/utils';

import type { Metric } from '@/components/common/metric';
import type { ReactNode } from 'react';

export interface DashboardMetricsProps {
  nodesOnline: Metric<number>;
  nodesTotal: Metric<number>;
  /** Names of the servers that are not answering, in the shared order. */
  nodesDown: string[];
  keysActive: Metric<number>;
  keysTotal: Metric<number>;
  /** People online across the fleet, an estimate the stats worker refreshes every minute. */
  people: Metric<number>;
  /** People seen at some point in the last 15 minutes. */
  people15m?: Metric<number>;
  trends?: DashboardTrends;
  range: MonitoringRange;
  onRange: (range: MonitoringRange) => void;
  notice?: ReactNode;
  chartLoading?: boolean;
  chartError?: boolean;
  /** TCP connections on the servers that reported in the last few minutes. */
  connections: Metric<number>;
  /** Octets moved over the last 24h, absent while no server has two readings. */
  traffic: Metric<number>;
  /** Octets moved in the 24h before, absent unless the history covers that whole day. */
  trafficBefore: Metric<number>;
  loading?: boolean;
}

const PeopleChart = lazy(() => import('./PeopleChart'));

/** The change against the day before as a signed whole percent, or null when there is nothing to compare. */
function trafficDelta(traffic: Metric<number>, before: Metric<number>): number | null {
  if (!isMetricPresent(traffic) || !isMetricPresent(before) || before <= 0) return null;
  return Math.round(((traffic - before) / before) * 100);
}

export function DashboardMetrics(props: DashboardMetricsProps) {
  const { nodesOnline, nodesTotal, nodesDown, keysActive, keysTotal, people, people15m, connections, traffic, loading } = props;
  const { t, i18n } = useTranslation();
  const num = (value: number) => formatNumber(value, i18n.language);
  const bytes = isMetricPresent(traffic) ? splitBytes(traffic, 1, i18n.language) : null;
  const delta = trafficDelta(traffic, props.trafficBefore);

  const downSub =
    nodesDown.length === 0
      ? isMetricPresent(nodesTotal) && nodesTotal > 0 && nodesOnline === nodesTotal && !props.notice
        ? t('dashboard.tile_nodes_offline_none')
        : undefined
      : nodesDown.length === 1
        ? t('dashboard.tile_nodes_down_one', { name: nodesDown[0] })
        : t('dashboard.tile_nodes_down_many', { name: nodesDown[0], more: num(nodesDown.length - 1) });

  const rows = [
    {
      icon: Server,
      label: t('dashboard.nodes_online'),
      to: '/nodes',
      value: (
        <>
          <MetricValue value={nodesOnline} format={num} />
          <span className="text-mute" aria-hidden="true">
            {' / '}
          </span>
          <MetricValue value={nodesTotal} format={num} className="text-mute" />
        </>
      ),
      sub: props.notice && nodesDown.length === 1 ? undefined : downSub,
      subTone: nodesDown.length > 0 ? 'text-err' : undefined,
    },
    {
      icon: Users,
      label: t('dashboard.keys_active'),
      to: '/users',
      value: <MetricValue value={keysActive} format={num} />,
      sub: isMetricPresent(keysTotal) ? t('dashboard.tile_keys_of', { value: num(keysTotal) }) : undefined,
    },
    {
      icon: ArrowDownUp,
      label: t('dashboard.total_traffic'),
      to: '/monitoring',
      value: <MetricValue value={bytes ? bytes.value : null} unit={bytes?.unit} />,
      sub:
        delta === null
          ? undefined
          : t('dashboard.traffic_delta', { value: `${delta > 0 ? '+' : delta < 0 ? '−' : '±'}${num(Math.abs(delta))}%` }),
    },
  ];

  return (
    <div className="grid min-w-0 gap-3 sm:gap-5 xl:grid-cols-[minmax(0,1.85fr)_minmax(340px,1fr)]">
      <section className="flex min-w-0 flex-col rounded-surface border border-hairline bg-card p-4 sm:p-5 sm:px-6">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <Tooltip>
            <TooltipTrigger
              render={<Link to="/monitoring" className="text-body font-semibold hover:text-brand-ink sm:text-base" />}
            >
              {t('common.people_online')}
            </TooltipTrigger>
            <TooltipContent side="bottom">
              <span className="block max-w-xs space-y-1">
                {isMetricPresent(people15m) && (
                  <span className="block">{t('dashboard.people_15m', { value: num(people15m) })}</span>
                )}
                <span className="block">{t('dashboard.people_hint')}</span>
              </span>
            </TooltipContent>
          </Tooltip>
          <SegmentedControl
            className="border-transparent bg-background [&_button]:px-2 [&_button]:text-xs [&_button]:font-medium sm:[&_button]:px-3 [&_button[aria-checked=true]]:bg-hairline-strong"
            label={t('monitoring.range_label')}
            value={props.range}
            onChange={props.onRange}
            options={MONITORING_RANGES.map((r) => ({ value: r, label: t(`refresh.range_${r}`) }))}
          />
        </div>
        <div className="mt-1 mb-3 flex flex-wrap items-baseline gap-x-4 gap-y-1">
          <span className="text-[30px] leading-tight font-semibold tracking-tight tabular-nums sm:text-[40px] [&_[data-metric=absent]]:text-body">
            {loading ? (
              <Skeleton className="h-10 w-24" />
            ) : (
              <MetricValue
                value={people}
                format={(v) => t('common.approx', { value: num(v), context: v === 0 ? 'zero' : undefined })}
              />
            )}
          </span>
          {isMetricPresent(connections) && (
            <span className="text-label text-mute sm:text-body">
              {t('common.connections_count', { value: num(connections) })}
            </span>
          )}
        </div>
        <div className="relative min-h-[108px] flex-1 sm:min-h-44">
          <div className="absolute inset-0">
            {props.chartLoading ? (
              <Skeleton className="h-full" />
            ) : props.trends?.people?.length ? (
              <Suspense fallback={<Skeleton className="h-full" />}>
                <PeopleChart trends={props.trends} range={props.range} />
              </Suspense>
            ) : (
              <p role="status" className="grid h-full place-items-center text-center text-label text-mute">
                {t(props.chartError ? 'common.error_generic' : 'dashboard.sessions_chart_empty')}
              </p>
            )}
          </div>
        </div>
      </section>
      <section className="flex min-w-0 flex-col justify-between rounded-surface border border-hairline bg-card px-4 py-1 sm:px-6 sm:py-3">
        <div className="hidden items-center justify-between gap-2 py-2 sm:flex">
          <h2 className="text-title">{t('refresh.state')}</h2>
          <Link className="inline-flex items-center gap-1 text-label text-brand-ink hover:underline" to="/monitoring">
            {t('nav.monitoring')}
            <ArrowUpRight size={15} />
          </Link>
        </div>
        {props.notice}
        <div className="divide-y divide-hairline">
          {rows.map(({ icon: Icon, label, to, value, sub, subTone }) => (
            <Link key={to} to={to} className="group flex min-h-10 flex-wrap items-center gap-x-2 py-2.5 tabular-nums sm:min-h-14">
              <span className="flex flex-1 items-center gap-2 text-label text-mute group-hover:text-brand-ink sm:text-body">
                <Icon className="size-4 shrink-0" strokeWidth={1.6} />
                {label}
              </span>
              <span className="font-semibold sm:text-base [&_[data-metric=absent]]:text-label">
                {loading ? <Skeleton className="h-5 w-12" /> : value}
              </span>
              {!loading && sub && (
                <span
                  className={cn(
                    'text-label text-mute',
                    to !== '/users' && 'basis-full pl-6 text-micro',
                    to === '/monitoring' && 'max-sm:sr-only',
                    subTone,
                  )}
                >
                  {sub}
                </span>
              )}
            </Link>
          ))}
        </div>
      </section>
    </div>
  );
}
