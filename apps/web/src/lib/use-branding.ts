import { useQuery } from '@tanstack/react-query';
import type { Branding } from '@bpanel/shared';
import { api } from './api';

export function usePublicBranding() {
  return useQuery({
    queryKey: ['public-branding'],
    queryFn: () => api<Branding>('/public/branding'),
    staleTime: 60_000,
  });
}
