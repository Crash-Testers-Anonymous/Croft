import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

// Separate config, not a mode flag on vitest.config.ts's own `include` — integration tests need
// a real Docker daemon (Testcontainers spins up postgres:16-alpine per test file) and take
// seconds rather than milliseconds per file, both of which make them wrong to run as part of the
// default `npx vitest run`/CI `test` step. See docs/testing-integration.md for the full
// rationale and package.json's `test:integration` script for how this gets invoked.
export default defineConfig({
  test: {
    include: ['packages/*/test/**/*.integration.test.ts'],
    environment: 'node',
    // Container startup (image pull on first run, container boot, migrations) is the dominant
    // cost here, not the queries themselves — vitest.config.ts's own 20s ceiling (already raised
    // once for CI CPU contention reasons — see that file's comment) is comfortably enough for
    // the unit suite but too tight for "pull postgres:16-alpine cold + start + migrate" on a
    // slow connection or an already-loaded Docker daemon.
    testTimeout: 60_000,
    hookTimeout: 60_000,
  },
  resolve: {
    alias: [
      {
        find: /^@streamtool\/shared(?:\/(.*))?$/,
        replacement: `${fileURLToPath(new URL('./packages/shared/src/', import.meta.url))}$1`,
        customResolver: (source) => (source.endsWith('/') ? `${source}index.ts` : `${source}.ts`),
      },
      {
        find: '@streamtool/db/run-migrations',
        replacement: fileURLToPath(new URL('./packages/db/src/run-migrations.ts', import.meta.url)),
      },
      {
        find: '@streamtool/db',
        replacement: fileURLToPath(new URL('./packages/db/src/index.ts', import.meta.url)),
      },
    ],
  },
});
