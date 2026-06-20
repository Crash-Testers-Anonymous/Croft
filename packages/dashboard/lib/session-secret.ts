import { randomBytes } from 'node:crypto';
import { readFileSync, renameSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/**
 * A random value that changes every container/process restart, mixed into the actual
 * iron-session encryption password below so that every session cookie sealed before a restart
 * fails to unseal after one, unconditionally — not just when the DB the session's userId points
 * at happens to be gone (the bug that prompted this), but for any restart at all: a deploy, a
 * crash-restart, `docker compose restart dashboard`. iron-session just returns an empty session
 * on a failed unseal, which the existing `!session.userId` check in proxy.ts/session.ts already
 * treats as logged-out — no separate "is this session still valid" check needed anywhere else.
 *
 * This is a deliberate design choice, not a workaround: DASHBOARD_SESSION_SECRET alone staying
 * constant across restarts was the actual bug (a session survived a full Postgres volume wipe
 * because the cookie was still a valid decrypt against the same static secret). Mixing in a
 * process-lifetime-only nonce means the operator never has to remember to rotate
 * DASHBOARD_SESSION_SECRET by hand to force a clean slate — every restart already does it.
 *
 * MUST be read from a file on disk, not just held in an in-memory module-level variable — Next.js
 * bundles middleware (proxy.ts) separately from Route Handlers/Server Components, so a plain
 * `randomBytes()` at module scope produces a DIFFERENT value per bundle even within the same OS
 * process. That shipped briefly and broke login outright (every cookie rejected immediately, not
 * just after a restart) because proxy.ts and session.ts derived two different passwords. A file
 * in /tmp is per-container (not a mounted volume, nothing else writes here), so it's naturally
 * fresh on every restart while still being one physical value both bundles read.
 *
 * packages/dashboard/Dockerfile's CMD writes this file synchronously BEFORE `node` even starts —
 * that's the real fix, it means there's no race window at all in the deployed container, since
 * both bundles' first-ever read sees one already-complete file. The read-or-create fallback below
 * only matters for `next dev`/non-Docker local runs, and has to be genuinely race-safe on its
 * own: an earlier version used `writeFileSync(path, data, {flag:'wx'})` directly, which let a
 * concurrent reader observe the file after its `open(O_CREAT|O_EXCL)` but before its `write()` —
 * a real, reproduced-in-testing empty read, not a theoretical one. Write-to-a-unique-temp-path
 * then `renameSync` avoids that: POSIX rename is atomic, so any reader only ever sees the file
 * fully absent or fully written, never partial.
 */
const NONCE_PATH = join(tmpdir(), 'streamtool-dashboard-session-nonce');

function readOrCreateRestartNonce(): string {
  try {
    return readFileSync(NONCE_PATH, 'utf8');
  } catch {
    const fresh = randomBytes(16).toString('hex');
    const tempPath = `${NONCE_PATH}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`;
    writeFileSync(tempPath, fresh);
    try {
      renameSync(tempPath, NONCE_PATH);
    } catch {
      // Lost the rename race to another process — fine, discard our temp file's content and
      // read back whichever one actually landed; renameSync itself is atomic so NONCE_PATH is
      // never observable as partially written, regardless of who won.
    }
    return readFileSync(NONCE_PATH, 'utf8');
  }
}

/** Shared by session.ts (Server Components/Route Handlers, via next/headers's cookies()) and
 * proxy.ts (middleware, via the raw NextRequest/NextResponse pair) — both must derive the exact
 * same password to unseal each other's cookies within one running container. */
export function resolveSessionPassword(): string {
  const configured = process.env.DASHBOARD_SESSION_SECRET;
  if (!configured || configured.length < 32) {
    throw new Error('DASHBOARD_SESSION_SECRET must be set to a string of at least 32 characters');
  }
  return `${configured}:${readOrCreateRestartNonce()}`;
}
