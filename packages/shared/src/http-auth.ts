/**
 * Bearer-token auth for every service's HTTP API, shared so no service
 * reinvents it (or skips it, as `core`'s REST API — including the
 * `code.execute` action step — did before this existed: unauthenticated,
 * reachable, arbitrary JS execution).
 *
 * Framework-agnostic on purpose: expressed only in terms of the minimal
 * request/response shape auth needs, so `shared` doesn't have to depend on
 * express just for types. Every service's real express Request/Response is
 * structurally compatible.
 *
 * Fails closed: with `NODE_ENV=production` and no token configured, the
 * service refuses to start rather than quietly running open.
 */
import { timingSafeEqual } from 'node:crypto';

export interface MinimalRequest {
  path: string;
  header(name: string): string | undefined;
}

export interface MinimalResponse {
  status(code: number): MinimalResponse;
  json(body: unknown): MinimalResponse;
}

export type MinimalNext = () => void;

const DEFAULT_PUBLIC_PATHS = ['/health', '/ready'];

/** Constant-time string compare — safe for tokens/secrets, not just equal-length buffers. */
export function constantTimeEqual(a: string, b: string): boolean {
  const aBuf = Buffer.from(a);
  const bBuf = Buffer.from(b);
  if (aBuf.length !== bBuf.length) {
    // Still run a same-length comparison so an early return isn't itself a
    // length-based timing side channel on top of the one this exists to close.
    timingSafeEqual(aBuf, aBuf);
    return false;
  }
  return timingSafeEqual(aBuf, bBuf);
}

export function resolveServiceToken(envVar = 'SERVICE_TOKEN'): string | undefined {
  const token = process.env[envVar];
  return token && token.length > 0 ? token : undefined;
}

export interface ServiceAuthOptions {
  serviceName: string;
  /**
   * Paths that skip auth. An entry ending in '/' matches as a prefix (e.g. '/audio/' matches
   * '/audio/<filename>') — for static file serving a browser <audio>/<img> tag fetches directly
   * and can't attach a Bearer header. Everything else matches exactly. Defaults to
   * ['/health', '/ready'] — k8s probes hit both without an Authorization header.
   */
  publicPaths?: string[];
}

function isPublicPath(path: string, publicPaths: string[]): boolean {
  return publicPaths.some((p) => (p.endsWith('/') ? path.startsWith(p) : path === p));
}

/**
 * Returns Express-shaped auth middleware. Call once per service at startup —
 * it throws synchronously if production has no token configured, which is
 * meant to blow up `main()` the same way a missing DATABASE_URL does.
 */
export function requireServiceToken(token: string | undefined, opts: ServiceAuthOptions) {
  const publicPaths = opts.publicPaths ?? DEFAULT_PUBLIC_PATHS;

  if (!token) {
    if (process.env.NODE_ENV === 'production') {
      throw new Error(
        `[${opts.serviceName}] SERVICE_TOKEN is not set. Refusing to start with an open HTTP API ` +
          'in production — generate one with `openssl rand -base64 32` and set SERVICE_TOKEN in .env.',
      );
    }
    console.warn(
      `[${opts.serviceName}] SERVICE_TOKEN is not set — HTTP API is UNAUTHENTICATED. ` +
        'Only acceptable for local development.',
    );
  }

  return (req: MinimalRequest, res: MinimalResponse, next: MinimalNext): void => {
    if (!token || isPublicPath(req.path, publicPaths)) {
      next();
      return;
    }
    const header = req.header('authorization') ?? '';
    const presented = header.startsWith('Bearer ') ? header.slice('Bearer '.length) : '';
    if (!presented || !constantTimeEqual(presented, token)) {
      res.status(401).json({ error: 'unauthorized' });
      return;
    }
    next();
  };
}
