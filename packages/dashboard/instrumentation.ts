// Next.js server hook (see node_modules/next/dist/docs/01-app/03-api-reference/03-file-conventions/instrumentation.md):
// `register` runs once per server instance, `onRequestError` for every server-side error.
// Error reporting to GlitchTip is off unless SENTRY_DSN is set. Only the error itself is sent,
// never the request (see @streamtool/shared's errreport.ts).
import type { Instrumentation } from 'next';

export async function register() {
  // Node runtime only: the SDK is not for the edge runtime.
  if (process.env.NEXT_RUNTIME !== 'nodejs') return;
  const { initErrorReporting } = await import('@streamtool/shared/errreport');
  initErrorReporting({ component: 'dashboard' });
  // Next serves no request until register() returns. No DATABASE_URL (a build, a bare `next dev`):
  // nothing to wait for.
  if (!process.env.DATABASE_URL) return;
  const [{ waitForSchema }, { db }] = await Promise.all([
    import('@streamtool/db'),
    import('./lib/db'),
  ]);
  await waitForSchema(db());
}

export const onRequestError: Instrumentation.onRequestError = async (err) => {
  if (process.env.NEXT_RUNTIME !== 'nodejs') return;
  const { reportError, flushErrorReporting } = await import('@streamtool/shared/errreport');
  reportError(err);
  await flushErrorReporting();
};
