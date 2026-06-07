import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['packages/*/src/**/*.test.ts', 'packages/dashboard/lib/**/*.test.ts'],
    environment: 'node',
  },
  resolve: {
    alias: {
      // Mirrors packages/dashboard/tsconfig.json's "@/*" -> "./*" path mapping, so
      // dashboard tests (which live outside a src/ dir, unlike every other package)
      // can import with the same specifiers the app code itself uses.
      '@': fileURLToPath(new URL('./packages/dashboard', import.meta.url)),
    },
  },
});
