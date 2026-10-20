import { QueryClient } from '@tanstack/react-query';

/**
 * Retries are off: nothing here reaches a network yet, so a retry would only delay the
 * render. Turn them on in the task that wires `apps/api`.
 */
export const queryClient = new QueryClient({
  defaultOptions: {
    queries: { retry: false, refetchOnWindowFocus: false, staleTime: 30_000 },
  },
});
