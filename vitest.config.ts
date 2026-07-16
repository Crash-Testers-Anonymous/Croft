import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['packages/*/src/**/*.test.ts', 'packages/dashboard/lib/**/*.test.ts'],
    environment: 'node',
    // vitest's 5s default has repeatedly proven too tight on Woodpecker's CPU-limited CI
    // container — see BCRYPT_COST below for the first round of this (bcryptjs cost-12 starving
    // the whole worker pool via CPU contention, dragging unrelated instant tests over the same
    // timeout). That fix bought headroom, not immunity: the suite has kept growing since, and
    // the same cascading timeout ("Test timed out in 5000ms" + a sibling file's mocked db
    // throwing "no queued response" as the timed-out-but-not-cancelled prior test's in-flight
    // code keeps consuming a shared mock past its own beforeEach reset) recurred on CI even with
    // BCRYPT_COST=4. Raising the ceiling here is the durable fix — it doesn't depend on the
    // suite never growing enough to retrigger the same contention again.
    testTimeout: 20_000,
    env: {
      // bcryptjs (pure JS, no native binding) at the real production cost factor (12) is slow
      // enough on its own to threaten the default 5s test timeout, and — being pure
      // single-threaded CPU work — starves whatever else vitest's worker pool is running
      // concurrently on a CPU-limited CI runner even worse. 4 is bcrypt's minimum valid cost;
      // still exercises the exact same hash-and-verify code path, just fast. See
      // packages/dashboard/lib/auth/local.ts's BCRYPT_COST for the production default.
      BCRYPT_COST: '4',
    },
  },
  resolve: {
    alias: [
      // Mirrors packages/dashboard/tsconfig.json's "@/*" -> "./*" path mapping, so
      // dashboard tests (which live outside a src/ dir, unlike every other package)
      // can import with the same specifiers the app code itself uses.
      {
        find: '@',
        replacement: fileURLToPath(new URL('./packages/dashboard', import.meta.url)),
      },
      // Every in-repo workspace package resolves to its own dist/ (see each package.json's
      // "exports") — correct for real consumers, but it means a test run silently uses
      // whatever was last built rather than the source under test. A stale or partially
      // rebuilt dist/ (e.g. `tsc --build` interrupted mid-write, or a package whose build
      // was skipped) then produces confusing failures that point at the CONSUMING code
      // ("formatDuration is not a function" in builtin.ts) instead of at the real cause
      // (shared wasn't rebuilt). Aliasing straight to src/ makes `vitest run` always exercise
      // the code as written, with zero build step required first — matching how dashboard's
      // own "@/*" alias above already works.
      //
      // Regex form (not a plain string->string map) so this covers every one of
      // @streamtool/shared's subpath exports (package.json's "./otel", "./crypto", etc. — see
      // that file's own doc comment for why they exist) generically, rather than needing a new
      // alias entry added here every time shared grows another one. The bare "@streamtool/shared"
      // barrel import is just "@streamtool/shared/index" with an empty subpath, handled by the
      // `(.*)` group matching '' and resolving to '.../src/index.ts'.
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
