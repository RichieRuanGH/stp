import { QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { queryClient } from '../api/query-client';
import { AuthProvider } from './auth-state';
import { LangProvider } from './lang-state';
import { ThemeProvider } from './theme-state';

/**
 * Composed app providers. The TanStack Query client joins this in plan Task 13 and the auth
 * provider in Task 15 — keeping the composition in one file means tests and the entry point
 * never drift apart on provider order.
 */
export function AppShellProviders({ children }: { readonly children: ReactNode }) {
  return (
    <QueryClientProvider client={queryClient}>
      <LangProvider>
        <ThemeProvider>
          <AuthProvider>{children}</AuthProvider>
        </ThemeProvider>
      </LangProvider>
    </QueryClientProvider>
  );
}
