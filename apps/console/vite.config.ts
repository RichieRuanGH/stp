import react from '@vitejs/plugin-react';
// `defineConfig` comes from vitest/config, not vite: it re-exports Vite's and adds the
// `test` key, so a combined Vite + Vitest config typechecks.
import { defineConfig } from 'vitest/config';

export default defineConfig({
  plugins: [react()],
  // strictPort is deliberate: the root landing page in the old Express app links to port
  // 5173 by name, so Vite silently moving to 5174 would break that link in a way nobody
  // notices until they click it.
  server: { port: 5173, strictPort: true },
  test: {
    environment: 'jsdom',
    setupFiles: ['./vitest.setup.ts'],
    globals: true,
    include: ['src/**/*.test.{ts,tsx}'],
  },
});
