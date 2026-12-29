/** Croft's own API, found and called by what docs/develop/openapi.json says. That file is made from
 * the docs, and a test keeps those complete. */
import openapi from '../../../docs/develop/openapi.json';

/** The services an assistant may call, where they are, and which token they want. The others only
 * serve these, or viewers. */
const SERVICES: Record<string, { url: () => string; token: () => string | undefined }> = {
  core: { url: () => process.env.CORE_URL ?? 'http://core:4000', token: serviceToken },
  tts: { url: () => process.env.TTS_URL ?? 'http://tts:4005', token: serviceToken },
  ai: { url: () => process.env.AI_URL ?? 'http://ai:4006', token: serviceToken },
  overlays: {
    url: () => process.env.OVERLAYS_URL ?? 'http://overlays:4007',
    token: () => process.env.OVERLAYS_TOKEN,
  },
};
function serviceToken() {
  return process.env.SERVICE_TOKEN;
}

interface Operation {
  tags?: string[];
  description?: string;
}
export interface ApiRoute {
  service: string;
  method: string;
  path: string;
  about: string;
}

/** openapi.json puts the service in front of every path; the service itself does not know it. */
const ownPath = (path: string, service: string) => path.slice(service.length + 1);

export const ROUTES: ApiRoute[] = Object.entries(
  openapi.paths as unknown as Record<string, Record<string, Operation>>,
).flatMap(([path, methods]) =>
  Object.entries(methods).flatMap(([method, operation]) => {
    const service = operation.tags?.[0] ?? '';
    if (!(service in SERVICES) || !Array.isArray(operation.tags)) return [];
    return {
      service,
      method: method.toUpperCase(),
      path: ownPath(path, service),
      about: operation.description ?? '',
    };
  }),
);

/** Routes with all of the words, or else with most of them. */
export function findRoutes(query: string, limit = 25): ApiRoute[] {
  const words = query.toLowerCase().split(/\W+/).filter(Boolean);
  return ROUTES.map((route) => {
    const text = `${route.service} ${route.method} ${route.path} ${route.about}`.toLowerCase();
    return { route, hits: words.filter((word) => text.includes(word)).length };
  })
    .filter(({ hits }) => hits > 0 || words.length === 0)
    .sort((a, b) => b.hits - a.hits)
    .slice(0, limit)
    .map(({ route }) => route);
}

const matches = (template: string, path: string) => {
  const [want, have] = [template.split('/'), path.split('/')];
  return (
    want.length === have.length &&
    want.every((part, i) => (part.startsWith('{') ? have[i] !== '' : part === have[i]))
  );
};

const SECRET_KEY =
  /(?:token|secret|password|passwd|api[-_]?key|private[-_]?key|stream[-_]?key|credential|cookie|authorization)/i;

/** Nothing secret goes to an assistant, whatever a route answers. */
export function withoutSecrets(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(withoutSecrets);
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value).map(([key, inner]) => [
        key,
        SECRET_KEY.test(key) && typeof inner === 'string' && inner
          ? '[hidden]'
          : withoutSecrets(inner),
      ]),
    );
  }
  // Links with a token in them.
  return typeof value === 'string' ? value.replace(/([?&]token=)[^&\s"']+/g, '$1[hidden]') : value;
}

const MAX_ANSWER = 60_000;

/** Calls a route of the catalogue, and nothing else. */
export async function callRoute(
  call: { service: string; method: string; path: string; body?: unknown },
  readOnly: boolean,
): Promise<{ status: number; body: string }> {
  const service = SERVICES[call.service];
  const method = call.method.toUpperCase();
  if (!service) throw new Error(`Unknown service "${call.service}".`);
  if (readOnly && method !== 'GET') {
    throw new Error(
      'This token can only read. The owner can make another one on the AI Access page.',
    );
  }
  const url = new URL(call.path, service.url());
  // The normalised path, so that dots or a host in it cannot lead anywhere else.
  const known =
    url.origin === new URL(service.url()).origin &&
    ROUTES.some(
      (r) => r.service === call.service && r.method === method && matches(r.path, url.pathname),
    );
  if (!known) throw new Error('No such route. Look for one with find_api.');
  const token = service.token();
  const res = await fetch(url, {
    method,
    headers: {
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...(call.body === undefined ? {} : { 'content-type': 'application/json' }),
    },
    body: call.body === undefined ? undefined : JSON.stringify(call.body),
    redirect: 'error',
    cache: 'no-store',
    signal: AbortSignal.timeout(20_000),
  });
  const type = res.headers.get('content-type') ?? '';
  if (!/json|text/.test(type)) return { status: res.status, body: `(${type || 'no content'})` };
  const text = await res.text();
  let body: string;
  try {
    body = JSON.stringify(withoutSecrets(JSON.parse(text)));
  } catch {
    body = String(withoutSecrets(text));
  }
  return {
    status: res.status,
    body: body.length > MAX_ANSWER ? `${body.slice(0, MAX_ANSWER)}… (cut off)` : body,
  };
}
