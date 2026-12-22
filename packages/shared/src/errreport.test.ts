import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { ErrorEvent } from '@sentry/node';
import * as Sentry from '@sentry/node';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  flushErrorReporting,
  initErrorReporting,
  reportError,
  scrubBreadcrumb,
  scrubEvent,
} from './errreport.js';
import { createLogger } from './logger.js';

// A fake GlitchTip: accepts Sentry envelopes over HTTP and keeps the bodies.
let server: Server;
const received: string[] = [];
let dsn = '';

beforeAll(async () => {
  server = createServer((req, res) => {
    let body = '';
    req.on('data', (c) => {
      body += c;
    });
    req.on('end', () => {
      received.push(body);
      res.writeHead(200).end('{}');
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const { port } = server.address() as AddressInfo;
  dsn = `http://publickey@127.0.0.1:${port}/1`;
});

afterAll(() => new Promise<void>((r) => server.close(() => r())));

function events(): Record<string, unknown>[] {
  return received
    .join('\n')
    .split('\n')
    .map((l) => {
      try {
        return JSON.parse(l) as Record<string, unknown>;
      } catch {
        return null;
      }
    })
    .filter((o): o is Record<string, unknown> => !!o && ('exception' in o || 'message' in o));
}

// Built at run time: the SDK sends the source lines around each frame (ContextLines), so a
// literal here would show up in the event and fail the test for the wrong reason.
const secret = (name: string) => [name, 'secret'].join('-');
const QUERY = secret('query');
const BODY = secret('body');
const HEADER = secret('header');
const COOKIE = secret('cookie');
const IP = ['203', '0', '113', '7'].join('.');

describe('error reporting', () => {
  it('is off without a DSN', () => {
    expect(initErrorReporting({ dsn: '', component: 'core' })).toBe(false);
  });

  it('sends an event with environment, release and component, without personal data', async () => {
    process.env.SENTRY_ENVIRONMENT = 'test-env';
    process.env.SENTRY_RELEASE = 'croft-core@v9.9.9';
    expect(initErrorReporting({ dsn, component: 'core' })).toBe(true);

    // What the SDK would attach from an incoming request, plus a user on the scope.
    Sentry.withScope((scope) => {
      scope.setUser({ id: 'u1', email: ['viewer', 'example.com'].join('@'), ip_address: IP });
      scope.setSDKProcessingMetadata({
        normalizedRequest: {
          url: `https://dash.example/api/accounts?token=${QUERY}#frag`,
          method: 'POST',
          query_string: `token=${QUERY}`,
          data: `{"accessToken":"${BODY}"}`,
          cookies: { session: COOKIE },
          headers: { authorization: `Bearer ${HEADER}`, cookie: `session=${COOKIE}` },
        },
      });
      reportError(new Error(`push failed for ${['viewer', 'example.com'].join('@')}`));
    });
    await flushErrorReporting(5000);

    const all = received.join('\n');
    const event = events().find((o) => 'exception' in o);
    expect(event, 'an error event reached the fake GlitchTip').toBeTruthy();
    expect(event?.environment).toBe('test-env');
    expect(event?.release).toBe('croft-core@v9.9.9');
    expect((event?.tags as Record<string, string> | undefined)?.component).toBe('core');
    expect(all).toContain('push failed for [email]');
    for (const s of [['viewer', 'example.com'].join('@'), QUERY, BODY, HEADER, COOKIE, IP]) {
      expect(all, s).not.toContain(s);
    }
    // Only method and the query-less URL survive of the request.
    expect(event?.request).toEqual({ method: 'POST', url: 'https://dash.example/api/accounts' });
    expect(event?.user).toBeUndefined();
  });

  it('reports error-level log lines with the error or message only, not other fields', async () => {
    received.length = 0;
    // Built at run time: the SDK sends source lines around each frame, so a literal would show up.
    const token = ['field', 'secret'].join('-');
    const quiet = ['not', 'reported'].join('-');
    const chat = ['chat', 'text'].join('-');
    const log = createLogger('test');
    log.warn(quiet, { token });
    log.error('connector failed', { error: new Error('socket closed'), token, chat });
    log.error('plain failure', { token, chat });
    await flushErrorReporting(5000);
    const all = received.join('\n');
    expect(all).toContain('socket closed');
    expect(all).toContain('plain failure');
    for (const s of [token, quiet, chat]) expect(all, s).not.toContain(s);
  });

  it('sends no console output (a library logging chat or tokens) as breadcrumbs', async () => {
    received.length = 0;
    const token = ['console', 'secret'].join('-');
    // The real console.error: the SDK records it through its own wrapper.
    console.error('irc message', { from: 'someone@example.com', token });
    reportError(new Error('after a console line'));
    await flushErrorReporting(5000);
    const all = received.join('\n');
    expect(all).toContain('after a console line');
    expect(all).not.toContain(token);
    expect(all).not.toContain('someone@example.com');
  });
});

describe('scrubEvent', () => {
  it('strips a fully populated event', () => {
    const ev = {
      message: 'mail to someone@example.com failed',
      user: { id: 'u1', email: 'someone@example.com', ip_address: '203.0.113.7' },
      request: {
        url: 'https://user:pw@dash.example/api/clusters?token=q-secret#frag',
        method: 'POST',
        data: '{"password":"body-secret"}',
        query_string: 'token=q-secret',
        cookies: { session: 'cookie-secret' },
        headers: { authorization: 'Bearer header-secret' },
        env: { REMOTE_ADDR: '203.0.113.7' },
      },
      exception: {
        values: [
          {
            type: 'E',
            value: 'for someone@example.com',
            stacktrace: {
              frames: [
                { context_line: 'const m = "someone@example.com";', pre_context: ['a@b.io'] },
              ],
            },
          },
        ],
      },
      breadcrumbs: [
        { message: 'x someone@example.com', data: { url: 'https://a.example/p?token=q-secret' } },
      ],
    } as unknown as ErrorEvent;

    const out = JSON.stringify(scrubEvent(ev));
    for (const s of [
      'q-secret',
      'body-secret',
      'header-secret',
      'cookie-secret',
      '203.0.113.7',
      'someone@example.com',
      'a@b.io',
      'pw@',
      'frag',
    ]) {
      expect(out, s).not.toContain(s);
    }
    expect(ev.request?.url).toBe('https://dash.example/api/clusters');
    expect(ev.request?.method).toBe('POST');
  });
});

describe('scrubBreadcrumb', () => {
  it('drops console breadcrumbs: they are whole log lines with their fields', () => {
    const b = {
      category: 'console',
      message: 'irc message token=log-secret',
      data: { arguments: ['irc message', { token: 'log-secret' }], logger: 'console' },
    };
    expect(scrubBreadcrumb(b)).toBeNull();
  });

  it('keeps only the URL path, method and status of an HTTP breadcrumb', () => {
    const b = {
      category: 'http',
      data: {
        url: 'https://u:pw@api.example/p?token=q-secret#frag',
        'http.request.method': 'GET',
        status_code: 500,
        'url.query': 'token=q-secret',
        'url.fragment': 'frag',
        extra: 'someone@example.com',
      },
    };
    expect(scrubBreadcrumb(b)?.data).toEqual({
      url: 'https://api.example/p',
      'http.request.method': 'GET',
      status_code: 500,
    });
  });
});
