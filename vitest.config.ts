import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: [
      'packages/*/src/**/*.test.ts',
      'packages/dashboard/lib/**/*.test.ts',
      'packages/dashboard/app/**/*.test.ts',
      'scripts/**/*.test.ts',
    ],
    environment: 'node',
    globalSetup: './vitest.global-setup.ts',
    // Worker threads, not child processes: in the ARC job container, killing a forked vitest
    // worker (tinypool ProcessWorker.terminate) fails with EACCES and fails the run after the
    // tests have passed. Threads have no child process to signal.
    pool: 'threads',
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
    coverage: {
      provider: 'v8',
      reporter: ['text', 'text-summary', 'lcov'],
      // Scoped explicitly to this repo's real source, not v8 coverage's default broad include —
      // without this, the "untested files" pass wanders into unrelated directories on this
      // machine (e.g. .claude/worktrees/** from past Claude Code sessions, each its own full
      // checkout including a built packages/dashboard/.next/ — Next.js turbopack output that v8
      // coverage can't even parse, throwing ENOENT trying to read its sourcemap) that happen to
      // sit inside this repo's working directory but aren't part of it.
      include: ['packages/*/src/**/*.ts', 'packages/dashboard/lib/**/*.ts'],
      // H5 in the engineering review's "should fix" list: a coverage gate at a realistic floor,
      // with the dist/src double-count fixed first. The double-count was real and measured: with
      // `dist/**` included, v8's coverage provider reports every built `dist/*.js` file (present
      // on disk from a prior `npm run build`) as a separate 0%-covered file ALONGSIDE its `src/
      // *.ts` counterpart, even though the alias config above makes every test actually import
      // the `.ts` source — v8 provider reports on any file matching `include` whether or not it
      // was ever executed. Measured before this exclude: 20.38% "All files". After: see the real
      // per-package numbers this repo actually has, which is what CORE_COVERAGE_MIN below is set
      // against — not the review's original ~13.7% ad-hoc measurement (taken before this session
      // added coverage to core/ai/dashboard/db, hundreds of new tests) and not the dist-inflated
      // number either.
      exclude: [
        'packages/*/dist/**',
        '**/*.config.{ts,js}',
        '**/*.d.ts',
        'packages/dashboard/.next/**',
        'packages/dashboard/app/**', // Next.js pages/route handlers — no coverage instrumentation attempted here yet, unlike lib/ (which IS covered and IS included)
        'packages/electron-overlay/**', // Electron shell; only its pure URL helper is unit tested
      ],
      // Floor, not a target — measured 50.79% statements against this exact config before
      // setting this (see the commit that added this block for the full before/after numbers).
      // Set below that measured value deliberately, matching the review's own "~40%, ratchet up"
      // suggestion: tight enough to catch a real regression (a change that deletes tests or adds
      // a large untested surface without any), loose enough that normal day-to-day work covering
      // some-but-not-all of a new file doesn't spuriously fail CI. Raise this over time as real
      // coverage grows — never lower it to make a red CI run pass.
      thresholds: {
        statements: 40,
        lines: 40,
      },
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
