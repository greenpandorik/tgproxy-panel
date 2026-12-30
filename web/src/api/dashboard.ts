import { useMutation, useQueries, useQuery, useQueryClient } from '@tanstack/react-query';

import { api } from '@/lib/api';
import { sessionGuard } from '@/lib/session';

import type { MonitoringRange } from './monitoring';
import type { Alert, DashboardSummary, DashboardTrends, SeriesPoint } from './types';
import type { UseQueryResult } from '@tanstack/react-query';

export const dashboardKeys = {
  summary: ['dashboard', 'summary'] as const,
  series: (nodeId: string) => ['dashboard', 'series', nodeId] as const,
  alerts: ['dashboard', 'alerts'] as const,
  trends: ['dashboard', 'trends'] as const,
};

export const useDashboardSummary = () =>
  useQuery({
    queryKey: dashboardKeys.summary,
    queryFn: () => api.get<DashboardSummary>('/api/v1/dashboard/summary'),
    refetchInterval: 10_000,
  });

export const useMonitoringSeries = (nodeId: string, from?: string, to?: string) => {
  const q = new URLSearchParams();
  if (from) q.set('from', from);
  if (to) q.set('to', to);
  const qs = q.toString();
  return useQuery({
    queryKey: dashboardKeys.series(nodeId),
    queryFn: () => api.get<{ points: SeriesPoint[] }>(`/api/v1/monitoring/nodes/${nodeId}/series${qs ? `?${qs}` : ''}`),
    enabled: !!nodeId,
    refetchInterval: 30_000,
  });
};

/** Fetches the last 24h monitoring series for several nodes at once (dashboard sessions chart + traffic-today), one query per node, in the same order as `nodeIds`. */
export const useNodesSeries24h = (nodeIds: string[]): UseQueryResult<{ points: SeriesPoint[] }>[] =>
  useQueries({
    queries: nodeIds.map((id) => ({
      queryKey: dashboardKeys.series(id),
      queryFn: () => api.get<{ points: SeriesPoint[] }>(`/api/v1/monitoring/nodes/${id}/series`),
      refetchInterval: 30_000,
    })),
  });

export const useAlerts = () =>
  useQuery({
    queryKey: dashboardKeys.alerts,
    queryFn: () => api.get<{ items: Alert[] }>('/api/v1/alerts'),
    refetchInterval: 15_000,
  });

/** The people series changes with the range. The daily totals and coverage do not. */
export const useDashboardTrends = (range: MonitoringRange = '24h') =>
  useQuery({
    queryKey: [...dashboardKeys.trends, range],
    queryFn: () =>
      api.get<DashboardTrends>(range === '24h' ? '/api/v1/dashboard/trends' : `/api/v1/dashboard/trends?range=${range}`),
    placeholderData: (previous) => (previous ? { ...previous, people: [] } : undefined),
    refetchInterval: 120_000,
  });

export type ReportIntervals = number[] | 'loading' | 'unavailable';

/** An empty array requires a successful response with no samples for this node. */
export function reportingFor(query: Pick<UseQueryResult<DashboardTrends>, 'isLoading' | 'isError' | 'data'>) {
  return (nodeId: string): ReportIntervals => {
    if (query.isLoading) return 'loading';
    if (query.isError || !query.data?.reporting) return 'unavailable';
    return query.data.reporting[nodeId] ?? [];
  };
}

/** Marks alerts read. They leave the list at once and come back if the panel refuses. */
export const useReadAlerts = () => {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (ids: number[]) => api.post<{ resolved: number }>('/api/v1/alerts/resolve', { ids }),
    onMutate: async (ids) => {
      const isCurrent = sessionGuard(qc);
      await qc.cancelQueries({ queryKey: dashboardKeys.alerts });
      if (!isCurrent()) return { isCurrent };
      const previous = qc.getQueryData<{ items: Alert[] }>(dashboardKeys.alerts);
      if (previous) {
        qc.setQueryData<{ items: Alert[] }>(dashboardKeys.alerts, {
          ...previous,
          items: previous.items.filter((a) => !ids.includes(a.id)),
        });
      }
      return { previous, isCurrent };
    },
    onError: (_error, _ids, context) => {
      if (context?.isCurrent() && context.previous) qc.setQueryData(dashboardKeys.alerts, context.previous);
    },
    onSettled: (_data, _error, _ids, context) => {
      if (!context?.isCurrent()) return;
      void qc.invalidateQueries({ queryKey: dashboardKeys.alerts });
      void qc.invalidateQueries({ queryKey: dashboardKeys.summary });
    },
  });
};
