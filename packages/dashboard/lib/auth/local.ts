import { schema } from '@streamtool/db';
import bcrypt from 'bcryptjs';
import { eq } from 'drizzle-orm';
import { db } from '@/lib/db';

export async function verifyLocalLogin(username: string, password: string) {
  const [user] = await db().select().from(schema.users).where(eq(schema.users.username, username));
  if (!user?.passwordHash) return null;
  const ok = await bcrypt.compare(password, user.passwordHash);
  return ok ? user : null;
}

/** Bootstraps the first local account. Refuses once any user exists. */
export async function createFirstAdmin(username: string, password: string) {
  const existing = await db().select({ id: schema.users.id }).from(schema.users).limit(1);
  if (existing.length > 0) {
    throw new Error('An account already exists — ask an existing admin to invite you.');
  }
  const passwordHash = await bcrypt.hash(password, 12);
  const [user] = await db().insert(schema.users).values({ username, passwordHash }).returning();
  return user;
}

export async function hasAnyUser() {
  const existing = await db().select({ id: schema.users.id }).from(schema.users).limit(1);
  return existing.length > 0;
}
