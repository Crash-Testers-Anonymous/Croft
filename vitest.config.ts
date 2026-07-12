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
    alias: {
      // Mirrors packages/dashboard/tsconfig.json's "@/*" -> "./*" path mapping, so
      // dashboard tests (which live outside a src/ dir, unlike every other package)
      // can import with the same specifiers the app code itself uses.
      '@': fileURLToPath(new URL('./packages/dashboard', import.meta.url)),
    },
  },
});
