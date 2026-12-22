/**
 * Error reporting to GlitchTip (Sentry protocol, @sentry/node).
 *
 * Imported through the `@streamtool/shared/errreport` subpath only, never the barrel, so a
 * process that does not report errors never loads the SDK.
 *
 * Configured by the SDK's own environment variables, set by the chart: SENTRY_DSN (from OpenBao;
 * unset means reporting is off and nothing leaves the process), SENTRY_ENVIRONMENT and
 * SENTRY_RELEASE. One GlitchTip project serves every Croft process; `component` tags which one.
 *
 * No personal data (this app handles stream-account tokens and chat content): the SDK's data
 * collection is switched off, no tracing, no local variables, and scrubEvent removes request
 * bodies, headers, cookies, query strings, the user and console output (breadcrumbs) from every
 * event and masks e-mail addresses before it is sent. Of a log line only the error (or the message) is sent, never its
 * fields.
 */

import type { Breadcrumb, ErrorEvent } from '@sentry/node';
import * as Sentry from '@sentry/node';
import { setErrorSink } from './logger.js';

export interface ErrorReportingOptions {
  /** Which Croft process this is (core, twitch, youtube, dashboard). */
  component: string;
  /** Defaults to process.env.SENTRY_DSN. */
  dsn?: string;
}

/** Starts the SDK when a DSN is set. Returns whether reporting is on. */
export function initErrorReporting(opts: ErrorReportingOptions): boolean {
  const dsn = opts.dsn ?? process.env.SENTRY_DSN;
  if (!dsn) return false;
  Sentry.init({
    dsn,
    environment: process.env.SENTRY_ENVIRONMENT,
    release: process.env.SENTRY_RELEASE,
    dataCollection: {
      userInfo: false,
      cookies: false,
      httpHeaders: false,
      httpBodies: [],
      urlQueryParams: false,
    },
    // Errors only: no performance tracing, and never local variable values.
    tracesSampleRate: 0,
    includeLocalVariables: false,
    beforeSend: scrubEvent,
    beforeBreadcrumb: scrubBreadcrumb,
  });
  Sentry.setTag('component', opts.component);
  setErrorSink(
    (message, error) => reportError(error, message),
    () => flushErrorReporting(),
  );
  return true;
}

/** Reports an error, or a message when there is no Error (no-op when reporting is off). */
export function reportError(err: unknown, message?: string): void {
  if (!Sentry.isInitialized()) return;
  if (err instanceof Error) Sentry.captureException(err);
  else Sentry.captureMessage(message ?? String(err), 'error');
}

export async function flushErrorReporting(timeoutMs = 2000): Promise<void> {
  if (Sentry.isInitialized()) await Sentry.flush(timeoutMs);
}

const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;
const maskEmails = (s: string | undefined) => s?.replace(EMAIL, '[email]');

function stripQuery(raw: string): string {
  try {
    const u = new URL(raw);
    u.search = '';
    u.hash = '';
    u.username = '';
    u.password = '';
    return u.toString();
  } catch {
    return '';
  }
}

/** beforeSend hook: never drops an event, only strips it. */
export function scrubEvent(event: ErrorEvent): ErrorEvent {
  if (event.request) {
    const r = event.request;
    delete r.data;
    delete r.cookies;
    delete r.query_string;
    delete r.headers;
    delete r.env;
    if (r.url) r.url = stripQuery(r.url);
  }
  delete event.user;
  if (event.message) event.message = maskEmails(event.message);
  for (const ex of event.exception?.values ?? []) {
    ex.value = maskEmails(ex.value);
    // Source lines around each frame (ContextLines): code, but mask anyway.
    for (const f of ex.stacktrace?.frames ?? []) {
      f.context_line = maskEmails(f.context_line);
      f.pre_context = f.pre_context?.map((l) => maskEmails(l) ?? '');
      f.post_context = f.post_context?.map((l) => maskEmails(l) ?? '');
    }
  }
  if (event.breadcrumbs) {
    event.breadcrumbs = event.breadcrumbs.map(scrubBreadcrumb).filter((b): b is Breadcrumb => !!b);
  }
  return event;
}

// Breadcrumb data kept: an HTTP call's URL (query stripped), method and status.
// Everything else (the query and fragment, log fields) is dropped.
const CRUMB_KEYS = new Set(['url', 'http.request.method', 'method', 'status_code']);

/** beforeBreadcrumb hook. Console breadcrumbs are dropped: they are whole log lines (a chat
 * library's included), with their fields in data.arguments. */
export function scrubBreadcrumb(b: Breadcrumb): Breadcrumb | null {
  if (b.category === 'console') return null;
  b.message = maskEmails(b.message);
  if (b.data) {
    b.data = Object.fromEntries(Object.entries(b.data).filter(([k]) => CRUMB_KEYS.has(k)));
    if (typeof b.data.url === 'string') b.data.url = stripQuery(b.data.url);
  }
  return b;
}
