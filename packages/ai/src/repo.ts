import { type Database, personaMemory, personas } from '@streamtool/db';
import { and, eq } from 'drizzle-orm';
import type { ChatMessage } from './types.js';

export type Persona = typeof personas.$inferSelect;
export type NewPersona = typeof personas.$inferInsert;

/** Trimmed to this many messages (role+content pairs) before being sent to Ollama or persisted. */
const MAX_MEMORY_MESSAGES = 40;

export async function listPersonas(db: Database): Promise<Persona[]> {
  return db.select().from(personas).orderBy(personas.id);
}

export async function listEnabledPersonas(db: Database): Promise<Persona[]> {
  return db.select().from(personas).where(eq(personas.enabled, true));
}

export async function getPersona(db: Database, id: number): Promise<Persona | undefined> {
  const [row] = await db.select().from(personas).where(eq(personas.id, id)).limit(1);
  return row;
}

export async function createPersona(db: Database, values: NewPersona): Promise<Persona> {
  const [row] = await db.insert(personas).values(values).returning();
  return row;
}

export async function updatePersona(
  db: Database,
  id: number,
  values: Partial<NewPersona>,
): Promise<Persona | undefined> {
  const [row] = await db
    .update(personas)
    .set({ ...values, updatedAt: new Date() })
    .where(eq(personas.id, id))
    .returning();
  return row;
}

export async function deletePersona(db: Database, id: number): Promise<void> {
  await db.delete(personas).where(eq(personas.id, id));
}

export async function loadMemory(
  db: Database,
  personaId: number,
  scopeKey: string,
): Promise<ChatMessage[]> {
  const [row] = await db
    .select()
    .from(personaMemory)
    .where(and(eq(personaMemory.personaId, personaId), eq(personaMemory.scopeKey, scopeKey)))
    .limit(1);
  return (row?.messages as ChatMessage[] | undefined) ?? [];
}

/**
 * Appends a user/assistant exchange and trims to MAX_MEMORY_MESSAGES, oldest
 * first. Two concurrent replies in the same scope (e.g. full-chat-mode firing
 * twice before the first write lands) would otherwise both read the same
 * "existing" messages and the loser's update clobbers the winner's exchange
 * out of memory — so this locks the row for the duration of the read-modify-
 * write instead of doing it as two separate round trips. The unique index on
 * (personaId, scopeKey) is what makes the ON CONFLICT upsert below safe.
 */
export async function appendMemory(
  db: Database,
  personaId: number,
  scopeKey: string,
  exchange: ChatMessage[],
): Promise<void> {
  await db.transaction(async (tx) => {
    await tx
      .insert(personaMemory)
      .values({ personaId, scopeKey, messages: [] })
      .onConflictDoNothing({ target: [personaMemory.personaId, personaMemory.scopeKey] });

    const [row] = await tx
      .select()
      .from(personaMemory)
      .where(and(eq(personaMemory.personaId, personaId), eq(personaMemory.scopeKey, scopeKey)))
      .for('update')
      .limit(1);

    const existing = (row?.messages as ChatMessage[] | undefined) ?? [];
    const trimmed = [...existing, ...exchange].slice(-MAX_MEMORY_MESSAGES);
    await tx
      .update(personaMemory)
      .set({ messages: trimmed, updatedAt: new Date() })
      .where(eq(personaMemory.id, row.id));
  });
}

export interface MemoryScopeSummary {
  scopeKey: string;
  messageCount: number;
  updatedAt: Date;
}

export async function listMemoryScopes(
  db: Database,
  personaId: number,
): Promise<MemoryScopeSummary[]> {
  const rows = await db.select().from(personaMemory).where(eq(personaMemory.personaId, personaId));
  return rows.map((row) => ({
    scopeKey: row.scopeKey,
    messageCount: (row.messages as unknown[] | null)?.length ?? 0,
    updatedAt: row.updatedAt,
  }));
}

export async function clearMemory(
  db: Database,
  personaId: number,
  scopeKey?: string,
): Promise<void> {
  if (scopeKey) {
    await db
      .delete(personaMemory)
      .where(and(eq(personaMemory.personaId, personaId), eq(personaMemory.scopeKey, scopeKey)));
  } else {
    await db.delete(personaMemory).where(eq(personaMemory.personaId, personaId));
  }
}
