/**
 * docs/develop/openapi.json, made from the routes the services really register. Fails when the file
 * is out of date or a route has no line in docs/develop/rest-api.md. Bring it up to date with
 *   npm run docs:api
 */
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Express } from 'express';
import { beforeAll, expect, it, vi } from 'vitest';
import { z } from 'zod';

const SPEC = new URL('../docs/develop/openapi.json', import.meta.url);
const REFERENCE = new URL('../docs/develop/rest-api.md', import.meta.url);
type Auth = 'service' | 'overlays' | 'viewer' | null;

interface Layer {
  name: string;
  handle: ((...args: unknown[]) => unknown) & { schema?: z.ZodType; stack?: Layer[] };
  route?: { path: string | string[]; methods: Record<string, boolean>; stack: Layer[] };
}
interface Route {
  method: string;
  path: string;
  middleware: string[];
  schema?: z.ZodType;
}

/** Stands in for the database, Redis and everything else: only the routes are of interest. */
const nothing: unknown = new Proxy(() => {}, {
  get: (_t, key) => (key === 'then' ? undefined : nothing),
  apply: () => nothing,
});
const any = nothing as never;

function routesOf(app: Express): Route[] {
  const { stack } = (app as unknown as { _router: { stack: Layer[] } })._router;
  return stack.flatMap(({ route }) => {
    if (!route) return [];
    const methods = Object.keys(route.methods).filter((m) => m !== '_all');
    return [route.path].flat().flatMap((path) =>
      methods.map((method) => ({
        method,
        path: String(path),
        middleware: route.stack.map((l) => l.name),
        schema: route.stack.find((l) => l.handle.schema)?.handle.schema,
      })),
    );
  });
}

const isHealth = (path: string) => path === '/health' || path === '/ready';
const service = (path: string): Auth => (isHealth(path) ? null : 'service');

const SERVICES: {
  name: string;
  port: number;
  app: () => Promise<Express>;
  auth: (route: Route) => Auth;
}[] = [
  {
    name: 'core',
    port: 4000,
    app: async () => (await import('../packages/core/src/http.js')).createHttpApp(any, any),
    auth: (r) => service(r.path),
  },
  {
    name: 'twitch',
    port: 4001,
    app: async () => (await import('../packages/twitch/src/http.js')).createHttpApp(any),
    auth: (r) => service(r.path),
  },
  {
    name: 'kick',
    port: 4009,
    app: async () => (await import('../packages/kick/src/http.js')).createHttpApp(any),
    auth: () => null,
  },
  {
    name: 'integrations',
    port: 4004,
    app: async () =>
      (await import('../packages/integrations/src/http.js')).createHttpApp([], any, 'x', any),
    auth: (r) => (r.path.endsWith('/webhook') ? null : service(r.path)),
  },
  {
    name: 'tts',
    port: 4005,
    app: async () => (await import('../packages/tts/src/http.js')).createHttpApp(any),
    auth: (r) => (/^\/(audio|sfx-files)\//.test(r.path) ? null : service(r.path)),
  },
  {
    name: 'ai',
    port: 4006,
    app: async () => (await import('../packages/ai/src/http.js')).createHttpApp(any, any),
    auth: (r) => service(r.path),
  },
  {
    name: 'overlays',
    port: 4007,
    app: async () =>
      (await import('../packages/overlays/src/http.js')).createHttpApp(any, any, any),
    auth: (r) => (r.middleware.includes('requireToken') ? 'overlays' : null),
  },
  {
    name: 'public-api',
    port: 4008,
    app: async () => (await import('../packages/public-api/src/http.js')).createHttpApp(),
    auth: (r) => (r.middleware.includes('requireViewer') ? 'viewer' : null),
  },
];

/** `get /actions/:` -> its note, per service, from the tables of the REST API page. */
function readNotes(): Map<string, string> {
  const notes = new Map<string, string>();
  const page = readFileSync(REFERENCE, 'utf8');
  for (const section of page.split(/^## /m).slice(1)) {
    const names = [...section.split('\n')[0].matchAll(/`([a-z-]+)` \(default port/g)];
    for (const row of section.matchAll(/^\| ([A-Z/]+) \| (.+?) \| ?(.*?) ?\|$/gm)) {
      for (const [, name] of names) {
        for (const method of row[1].split('/')) {
          for (const [, path] of row[2].matchAll(/`([^`]+)`/g)) {
            notes.set(key(name, method, path), row[3].replaceAll('\\|', '|'));
          }
        }
      }
    }
  }
  return notes;
}
/** Parameter names may differ between the page and the code. */
const key = (name: string, method: string, path: string) =>
  `${name} ${method.toLowerCase()} ${path.split('?')[0].replace(/[:<{]\w+[>}]?/g, ':')}`;

/** The first words of a note; one that starts with the body or the query says nothing as a title. */
function titleOf(note: string): string {
  const [first] = note.replaceAll('`', '').split(/ — |; |\. /);
  return /^(body|\?|\{|public$)/.test(first) ? '' : first.slice(0, 100);
}

function bodySchema(schema: z.ZodType | undefined, note: string) {
  if (schema) {
    const { $schema: _, ...json } = z.toJSONSchema(schema, { io: 'input', unrepresentable: 'any' });
    return json;
  }
  return /\bbody\b/i.test(note) ? { type: 'object' } : null;
}

const missing: string[] = [];
let spec: Record<string, unknown>;

beforeAll(async () => {
  // Never read from the machine this runs on: the file has to come out the same everywhere.
  vi.stubEnv('NODE_ENV', 'test');
  for (const name of ['SERVICE_TOKEN', 'OVERLAYS_TOKEN', 'PUBLIC_API_SESSION_SECRET']) {
    vi.stubEnv(name, 'docs');
  }
  // Uploads make their folder when the module loads.
  for (const name of ['SFX_DIR', 'AUDIO_CACHE_DIR', 'CLIPS_DIR', 'USER_OVERLAYS_DIR']) {
    vi.stubEnv(name, mkdtempSync(join(tmpdir(), 'croft-api-')));
  }
  const notes = readNotes();
  const paths: Record<string, Record<string, unknown>> = {};
  for (const { name, port, app, auth } of SERVICES) {
    for (const route of routesOf(await app())) {
      const note = notes.get(key(name, route.method, route.path));
      if (note === undefined) missing.push(`${name} ${route.method.toUpperCase()} ${route.path}`);
      const params = [...route.path.matchAll(/:(\w+)/g)].map(([, p]) => p);
      const path = route.path.replace(/:(\w+)(\([^)]*\))?/g, '{$1}');
      const body = bodySchema(route.schema, note ?? '');
      const needs = auth(route);
      // Two services can have the same path, so each has the service in front of it.
      const full = `/${name}${path}`;
      paths[full] ??= { servers: [{ url: `http://${name}:${port}` }] };
      paths[full][route.method] = {
        tags: [name],
        operationId: `${name}-${route.method}-${path}`.replace(/[^\w-]+/g, '-'),
        summary: (note ?? '')
          .split(/ — |; /)[0]
          .replaceAll('`', '')
          .slice(0, 110),
        description: note || undefined,
        security: needs ? [{ [needs]: [] }] : [],
        parameters: params.map((p) => ({
          name: p,
          in: 'path',
          required: true,
          schema: { type: 'string' },
        })),
        ...(body && route.method !== 'get'
          ? { requestBody: { content: { 'application/json': { schema: body } } } }
          : {}),
        responses: { default: { description: 'See the description.' } },
      };
    }
  }
  spec = {
    openapi: '3.1.0',
    info: {
      title: 'Croft HTTP API',
      version: '1',
      description:
        'Made by scripts/openapi.test.ts from the routes in the code. The first part of a path is the service, not part of the address: /core/actions is http://core:4000/actions.',
    },
    tags: SERVICES.map(({ name, port }) => ({ name, description: `Port ${port}` })),
    paths: Object.fromEntries(Object.entries(paths).sort(([a], [b]) => (a < b ? -1 : 1))),
    components: {
      securitySchemes: {
        service: { type: 'http', scheme: 'bearer', description: 'SERVICE_TOKEN' },
        overlays: { type: 'http', scheme: 'bearer', description: 'OVERLAYS_TOKEN, or ?token=' },
        viewer: {
          type: 'apiKey',
          in: 'cookie',
          name: 'streamtool_viewer',
          description: 'Viewer login',
        },
      },
    },
  };
}, 60_000);

it('every route has a line on the REST API page', () => {
  expect(missing).toEqual([]);
});

it('openapi.json is up to date (npm run docs:api)', () => {
  const text = `${JSON.stringify(spec, null, 2)}\n`;
  if (process.env.UPDATE_OPENAPI) writeFileSync(SPEC, text);
  expect(readFileSync(SPEC, 'utf8') === text).toBe(true);
});
