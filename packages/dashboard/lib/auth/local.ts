import { schema } from '@streamtool/db';
import bcrypt from 'bcryptjs';
import { eq } from 'drizzle-orm';
import { db } from '@/lib/db';

// bcryptjs is a pure-JS implementation (no native binding), so its cost factor is pure
// single-threaded CPU work with no way to offload it — a real production cost (12) genuinely
// starved Woodpecker's CI worker pool: local.test.ts never mocks bcrypt, so every run hashed a
// real password at full cost, and on a CPU-limited CI container that was slow enough to blow
// past vitest's 5s default test timeout and (via scheduler contention on the same throttled
// core) drag unrelated, otherwise-instant test files over that same timeout too. Overridable
// only so vitest.config.ts's `test.env` can lower it — dev/docker-compose/production all still
// get the real default.
const BCRYPT_COST = Number(process.env.BCRYPT_COST) || 12;

export async function verifyLocalLogin(username: string, password: string) {
  const [user] = await db().select().from(schema.users).where(eq(schema.users.username, username));
  if (!user?.passwordHash) return null;
  const ok = await bcrypt.compare(password, user.passwordHash);
  return ok ? user : null;
}

/** Bootstraps the first local account, as the sole 'owner'. Refuses once any user exists — a
 * *second* local account is never self-service (there's no public sign-up route); the owner
 * creates one from the Users page via createLocalUser below instead. */
export async function createFirstOwner(username: string, password: string) {
  const existing = await db().select({ id: schema.users.id }).from(schema.users).limit(1);
  if (existing.length > 0) {
    throw new Error('An account already exists — ask an existing admin to invite you.');
  }
  const passwordHash = await bcrypt.hash(password, BCRYPT_COST);
  const [user] = await db()
    .insert(schema.users)
    .values({ username, passwordHash, role: 'owner' })
    .returning();
  return user;
}

/** Owner-only — creates an additional local account at a caller-chosen role. Call sites must
 * enforce the owner check themselves (see users-actions.ts); this function has no opinion on who
 * is allowed to call it, same division of responsibility as every other *-actions.ts mutation in
 * this codebase (business logic here, authz at the call site via lib/authz.ts). */
export async function createLocalUser(username: string, password: string, role: string) {
  const passwordHash = await bcrypt.hash(password, BCRYPT_COST);
  const [user] = await db()
    .insert(schema.users)
    .values({ username, passwordHash, role })
    .returning();
  return user;
}

export async function hasAnyUser() {
  const existing = await db().select({ id: schema.users.id }).from(schema.users).limit(1);
  return existing.length > 0;
}
