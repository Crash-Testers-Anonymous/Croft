/**
 * Per-action authorization. Before this file, the dashboard had exactly one gate: "does a valid
 * session exist at all" (the layout's getSession() check) — not one server action anywhere
 * called requireUserId() or checked anything finer-grained. Since Next.js Server Actions are
 * directly POST-invocable regardless of what UI renders them, that meant "logged in == full
 * access" was the literal behavior, not just "roles aren't fine-grained yet." Every mutating
 * server action needs its own requireRole()/requireExactRoles() call — the page-level redirect
 * in a Server Component is a UX nicety (don't show a Mod a button they can't use), not the real
 * gate. See the design spec for the full page-to-role mapping this enforces.
 */
import { schema } from '@streamtool/db';
import { eq } from 'drizzle-orm';
import { db } from '@/lib/db';
import { getSession } from '@/lib/session';

export type Role = 'owner' | 'editor' | 'mod' | 'viewer' | 'noaccess';

export const ROLES: Role[] = ['owner', 'editor', 'mod', 'viewer', 'noaccess'];

/** Ranked owner > editor > mod... only for the parts of the hierarchy that are actually a
 * strict superset of the level below — 'mod' is NOT a subset of 'editor' (mod can write
 * Commands/Rewards/Loyalty that editor can't, and can't touch Actions/Integrations/etc that
 * editor can), so `requireRole('editor')` must not incidentally also let a mod through just
 * because of a shared numeric rank. Only use requireRole for genuinely nested checks (owner
 * strictly contains editor's read access, viewer is a strict subset of everyone above it);
 * use requireExactRoles for anything where 'mod' is a sideways branch, not a subset. */
const ROLE_RANK: Record<Role, number> = { noaccess: 0, viewer: 1, mod: 2, editor: 3, owner: 4 };

export class ForbiddenError extends Error {
  constructor(message = 'You do not have permission to do this.') {
    super(message);
    this.name = 'ForbiddenError';
  }
}

async function currentUserAndRole(): Promise<{ userId: number; role: Role }> {
  const session = await getSession();
  if (!session.userId) throw new ForbiddenError('Not signed in.');
  const [user] = await db()
    .select({ id: schema.users.id, role: schema.users.role })
    .from(schema.users)
    .where(eq(schema.users.id, session.userId));
  if (!user) throw new ForbiddenError('Account no longer exists.');
  return { userId: user.id, role: user.role as Role };
}

/** Non-throwing variant for the dashboard layout, which needs to render a different shell
 * (pending-approval screen) for a noaccess user rather than treat "no role" as an error. Returns
 * null for "not signed in" or "account no longer exists" — callers that need a hard requirement
 * should use requireRole/requireExactRoles instead. */
export async function getCurrentUserRole(): Promise<{ userId: number; role: Role } | null> {
  try {
    return await currentUserAndRole();
  } catch {
    return null;
  }
}

/** Throws unless the caller's role rank is >= minRole's rank. Only valid for genuinely nested
 * checks — see the ROLE_RANK comment above for why 'mod' can't be expressed this way. */
export async function requireRole(minRole: Role): Promise<{ userId: number; role: Role }> {
  const result = await currentUserAndRole();
  if (ROLE_RANK[result.role] < ROLE_RANK[minRole]) {
    throw new ForbiddenError();
  }
  return result;
}

/** Throws unless the caller's role is literally one of `roles` — use this whenever 'mod' is one
 * of the allowed roles, or whenever the allowed set isn't a clean top-of-hierarchy cutoff. */
export async function requireExactRoles(roles: Role[]): Promise<{ userId: number; role: Role }> {
  const result = await currentUserAndRole();
  if (!roles.includes(result.role)) {
    throw new ForbiddenError();
  }
  return result;
}
