import { useQuery } from '@tanstack/react-query';
import { api } from './api';

export function usePhpVersions(options: { nodeId?: string; accountId?: string } = {}) {
  return useQuery({
    queryKey: ['php-versions', options.nodeId ?? '', options.accountId ?? ''],
    queryFn: () => api<{ versions: string[] }>('/php/versions', {
      query: { node_id: options.nodeId, account_id: options.accountId },
    }),
    staleTime: 60_000,
  });
}
