'use server';

import { schema } from '@streamtool/db';
import { eq } from 'drizzle-orm';
import { revalidatePath } from 'next/cache';
import { requireExactRoles } from '@/lib/authz';
import { db } from '@/lib/db';

const PATH = '/bingo';

export async function addBingoPhrase(formData: FormData) {
  await requireExactRoles(['owner', 'editor']);
  const text = String(formData.get('text') ?? '').trim();
  if (!text) throw new Error('Phrase text is required.');
  await db().insert(schema.bingoPhrases).values({ text });
  revalidatePath(PATH);
}

export async function deleteBingoPhrase(id: number) {
  await requireExactRoles(['owner', 'editor']);
  await db().delete(schema.bingoPhrases).where(eq(schema.bingoPhrases.id, id));
  revalidatePath(PATH);
}
