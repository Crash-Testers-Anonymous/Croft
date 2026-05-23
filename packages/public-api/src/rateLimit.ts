/**
 * IP-based fixed-window rate limiter. In-memory only — this service has no Redis, and a single
 * process per deployment is the expected topology (see Helm chart, Phase 11), so there's no
 * cross-replica state to share. Deliberately simple: this is the one truly public-internet-facing
 * surface in the whole project, so every route gets a floor on abuse even without Redis.
 */
import type { NextFunction, Request, Response } from 'express';
import { config } from './config.js';

interface Window {
  count: number;
  resetAt: number;
}

const windows = new Map<string, Window>();

// Bounds memory under a distributed-IP flood — an attacker rotating source IPs fills this map
// faster than windows expire. Evict the oldest-to-reset entries once it grows too large.
const MAX_TRACKED_IPS = 50_000;

function clientIp(req: Request): string {
  // Trust proxy is NOT enabled (see index.ts) — req.ip is always the direct socket peer, never a
  // spoofable X-Forwarded-For, unless the deployment explicitly sets TRUST_PROXY.
  return req.ip ?? req.socket.remoteAddress ?? 'unknown';
}

export function rateLimit(req: Request, res: Response, next: NextFunction): void {
  const ip = clientIp(req);
  const now = Date.now();
  let win = windows.get(ip);
  if (!win || win.resetAt <= now) {
    win = { count: 0, resetAt: now + config.rateLimitWindowMs };
    if (windows.size >= MAX_TRACKED_IPS) {
      const oldest = windows.keys().next().value;
      if (oldest !== undefined) windows.delete(oldest);
    }
    windows.set(ip, win);
  }
  win.count++;
  if (win.count > config.rateLimitMax) {
    res.setHeader('retry-after', Math.ceil((win.resetAt - now) / 1000));
    res.status(429).json({ error: 'Too many requests.' });
    return;
  }
  next();
}
