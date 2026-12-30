import type { MonitoringRange } from '@/api/monitoring';
import { isWaiting } from './nodes/nodeDisplay';
import { ConnectionGuide, ServerNotice } from './dashboard/ConnectionGuide';
import { ChevronRight, UserPlus } from 'lucide-react';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';

import { reportingFor, useDashboardSummary, useDashboardTrends } from '@/api/dashboard';
import { useNodes } from '@/api/nodes';
import { useAuth } from '@/auth/AuthProvider';
import { ErrorState } from '@/components/common/ErrorState';
import { PageHeader } from '@/components/common/PageHeader';
import { Button } from '@/components/ui/button';
import { ENTER_CLASS, enterDelay } from '@/components/ui/motion';
import { Skeleton } from '@/components/ui/skeleton';
import { HelpButton } from '@/help';
import { NoServers } from '@/pages/nodes/NoServers';
import { ApiError } from '@/lib/api';
import { formatCompactAge } from '@/lib/format';

import { AttentionInbox } from './dashboard/AttentionInbox';
import { DashboardMetrics } from './dashboard/DashboardMetrics';
import { HistorySection } from './dashboard/HistorySection';
import { ServerCards } from './dashboard/ServerCards';

const RECENT_JOBS_LIMIT = 6;

function UpdatedAgo({ at }: { at: number }) {
  const { t, i18n } = useTranslation();
  const [, setTick] = useState(0);

  useEffect(() => {
    const id = window.setInterval(() => setTick((n) => n + 1), 1000);
    return () => window.clearInterval(id);
  }, []);

  if (!at) return null;
  const age = formatCompactAge(at, i18n.language);
  return age ? <>{t('dashboard.updated_ago', { value: age })}</> : null;
}

function CardsSkeleton() {
  return (
    <div className="grid grid-cols-[repeat(auto-fill,minmax(min(100%,260px),1fr))] gap-3" aria-hidden="true">
      {[0, 1, 2].map((i) => (
        <Skeleton key={i} className="h-36 w-full" />
      ))}
    </div>
  );
}

export function DashboardPage() {
  const { t } = useTranslation();
  const { isWriter } = useAuth();

  const summaryQuery = useDashboardSummary();
  const nodesQuery = useNodes();
  const [range, setRange] = useState<MonitoringRange>('24h');
  const trendsQuery = useDashboardTrends(range);

  const summary = summaryQuery.data;
  const trends = trendsQuery.data;
  const nodes = nodesQuery.data?.items ?? [];
  const attention =
    nodes.find((n) => n.status === 'offline' && !isWaiting(n)) ??
    nodes.find((n) => n.status === 'degraded') ??
    nodes.find(isWaiting);
  const first = nodes.length > 0 && nodes.every(isWaiting) ? nodes[0] : null;
  const hasLive = nodes.some((n) => n.status === 'online' || n.status === 'degraded');
  const loading = summaryQuery.isLoading || nodesQuery.isLoading;
  const failed = summaryQuery.isError || nodesQuery.isError;
  const header = <PageHeader title={t('dashboard.title')} actions={<HelpButton topic="dashboard" />} />;

  if (!loading && failed) {
    const error = summaryQuery.error ?? nodesQuery.error;
    return (
      <>
        {header}
        <ErrorState
          message={error instanceof ApiError ? error.message : t('common.error_generic')}
          retryLabel={t('common.refresh')}
          onRetry={() => {
            void summaryQuery.refetch();
            void nodesQuery.refetch();
          }}
        />
      </>
    );
  }

  if (!loading && nodes.length === 0) {
    return (
      <>
        {header}
        <NoServers />
      </>
    );
  }

  return (
    <>
      <PageHeader
        title={t('dashboard.title')}
        actions={
          <>
            <HelpButton topic="dashboard" />
            {isWriter && !first && (
              <Button nativeButton={false} render={<Link to="/users?create=1" />}>
                <UserPlus />
                <span className="sm:hidden">{t('refresh.add')}</span>
                <span className="hidden sm:inline">{t('dashboard.manage_access')}</span>
              </Button>
            )}
          </>
        }
      />

      <div className={ENTER_CLASS} style={enterDelay(0)}>
        {first ? (
          <ConnectionGuide node={first} writer={isWriter} />
        ) : (
          <DashboardMetrics
            loading={loading}
            nodesOnline={summary?.nodes.online}
            nodesTotal={summary?.nodes.total}
            nodesDown={nodes.filter((n) => n.status === 'offline' && !isWaiting(n)).map((n) => n.name)}
            keysActive={summary?.keys.active}
            keysTotal={summary ? summary.keys.total - summary.keys.revoked : undefined}
            people={hasLive ? summary?.people_online : undefined}
            people15m={summary?.people_online_15m}
            trends={trends}
            chartLoading={trendsQuery.isLoading || trendsQuery.isPlaceholderData}
            chartError={trendsQuery.isError}
            range={range}
            onRange={setRange}
            notice={attention && <ServerNotice node={attention} writer={isWriter} />}
            connections={hasLive ? summary?.sessions_live : undefined}
            traffic={trends?.traffic_24h}
            trafficBefore={trends?.traffic_prev_24h}
          />
        )}
      </div>
      <AttentionInbox hideEmpty />
      {(!first || nodes.length > 1) && (
        <section
          aria-labelledby="servers-title"
          className={`${ENTER_CLASS} overflow-hidden rounded-surface border border-hairline bg-card`}
          style={enterDelay(1)}
        >
          <div className="flex items-center justify-between gap-2 px-4 py-4 sm:px-6">
            <h2 id="servers-title" className="text-title text-foreground">
              {t('nodes.title')}
              <span className="ml-2 text-body font-medium text-mute">{nodes.length}</span>
            </h2>
            <Link className="inline-flex items-center gap-1 text-label text-brand-ink hover:underline" to="/nodes">
              {t('refresh.all_servers')}
              <ChevronRight size={15} />
            </Link>
          </div>
          {loading ? <CardsSkeleton /> : <ServerCards nodes={nodes} writer={isWriter} reporting={reportingFor(trendsQuery)} />}
        </section>
      )}
      <div className="flex flex-wrap items-baseline justify-between gap-3">
        <p className="text-label text-mute">
          <UpdatedAgo at={summaryQuery.dataUpdatedAt} />
        </p>
        {!first && <span className="hidden text-label text-mute md:block">{t('refresh.coverage_help')}</span>}
      </div>
      <HistorySection nodes={nodes} jobs={(summary?.recent_jobs ?? []).slice(0, RECENT_JOBS_LIMIT)} />
    </>
  );
}
