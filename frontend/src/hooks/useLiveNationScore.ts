import { useQuery } from '@tanstack/react-query';

import { isTransientApiError } from '@/api/errors';
import { fetchLiveNationScore } from '@/api/raids';

/**
 * A nation's current score from Politics & War (the API falls back to the cache), polled while
 * the page is open. Shared by the Raid and Nuke Targets pages, which use the same cache entry.
 */
export function useLiveNationScore(nationId: string | undefined) {
  return useQuery({
    queryKey: ['live-nation-score', nationId],
    queryFn: () => fetchLiveNationScore(Number(nationId)),
    enabled: nationId !== undefined,
    staleTime: 30_000,
    // A 404 (no such nation) won't change by asking again.
    refetchInterval: (query) =>
      query.state.status === 'error' && !isTransientApiError(query.state.error) ? false : 60_000,
    refetchOnWindowFocus: (query) =>
      query.state.status !== 'error' || isTransientApiError(query.state.error),
    retry: (failureCount, error) => failureCount < 1 && isTransientApiError(error),
  });
}
