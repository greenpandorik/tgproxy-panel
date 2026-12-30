import { useQuery } from '@tanstack/react-query';

import { api } from '@/lib/api';

/** `GET /api/v1/status/public` - session-protected panel status. */
export interface PublicStatus {
  version: string;
  nodes_total: number;
  nodes_online: number;
  nodes_pending?: number;
  relay_commit: string;
}

// Panel status: version, node counts and the relay commit, with no hostnames or names in it.
export const usePublicStatus = (options: { refetchInterval?: number } = {}) =>
  useQuery({
    queryKey: ['status', 'public'],
    queryFn: () => api.get<PublicStatus>('/api/v1/status/public'),
    staleTime: 60_000,
    refetchInterval: options.refetchInterval ?? 300_000,
    retry: false,
  });
