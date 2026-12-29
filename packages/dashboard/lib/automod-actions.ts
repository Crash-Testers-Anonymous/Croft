'use server';

import { schema } from '@streamtool/db';
import { eq } from 'drizzle-orm';
import { revalidatePath } from 'next/cache';
import { requireExactRoles } from '@/lib/authz';
import { db } from '@/lib/db';

const PATH = '/automod';

// Rule types whose threshold is a 0-1 fraction of the message (vs. a plain count, like
// 'longmessage''s char limit, 'repeated_chars''s run length, or 'emote_spam''s emote count) —
// keep in sync with packages/core/src/plugins/builtin/automod.ts's own FRACTION_RULE_TYPES.
const FRACTION_RULE_TYPES = new Set(['symbol_spam', 'color_spam', 'caps_spam']);
// Rule types that read minLength — keep in sync with core's automod.ts findTrippedRule.
const MIN_LENGTH_RULE_TYPES = new Set(['symbol_spam', 'caps_spam', 'repeated_chars']);

// What an empty field means — the same defaults as shared's automod-match.ts.
const DEFAULT_THRESHOLD: Record<string, number> = {
  symbol_spam: 0.5,
  color_spam: 0.5,
  caps_spam: 0.5,
  longmessage: 300,
  repeated_chars: 10,
  emote_spam: 15,
};

export async function createAutomodRule(formData: FormData) {
  await requireExactRoles(['owner', 'editor', 'mod']);
  const name = String(formData.get('name') ?? '').trim();
  const ruleType = String(formData.get('ruleType') ?? 'word');
  const action = String(formData.get('action') ?? 'warn');
  const timeoutSeconds = Number(formData.get('timeoutSeconds') ?? 600);
  const exemptAtLevel = String(formData.get('exemptAtLevel') ?? 'moderator');
  if (!name) throw new Error('Name is required');

  const patch: {
    name: string;
    ruleType: string;
    action: string;
    timeoutSeconds: number;
    exemptAtLevel: string;
    pattern?: string | null;
    threshold?: number | null;
    minLength?: number | null;
  } = { name, ruleType, action, timeoutSeconds, exemptAtLevel };

  if (ruleType === 'word') {
    const pattern = String(formData.get('pattern') ?? '').trim();
    if (!pattern) throw new Error('A word/phrase pattern is required for a word rule');
    patch.pattern = pattern;
  } else {
    const threshold = Number(formData.get('threshold') || DEFAULT_THRESHOLD[ruleType]);
    const isFraction = FRACTION_RULE_TYPES.has(ruleType);
    if (!Number.isFinite(threshold) || threshold <= 0 || (isFraction && threshold > 1)) {
      throw new Error(
        isFraction
          ? 'Threshold must be a number between 0 and 1'
          : 'Threshold must be a positive number',
      );
    }
    patch.threshold = threshold;

    if (MIN_LENGTH_RULE_TYPES.has(ruleType)) {
      const minLengthRaw = formData.get('minLength');
      const minLength = Number(minLengthRaw || 15);
      if (!Number.isFinite(minLength) || minLength <= 0) {
        throw new Error('Minimum message length must be a positive number');
      }
      patch.minLength = minLength;
    }
  }

  await db().insert(schema.automodRules).values(patch);
  revalidatePath(PATH);
}

export async function deleteAutomodRule(id: number) {
  await requireExactRoles(['owner', 'editor', 'mod']);
  await db().delete(schema.automodRules).where(eq(schema.automodRules.id, id));
  revalidatePath(PATH);
}

export async function toggleAutomodRule(id: number, enabled: boolean) {
  await requireExactRoles(['owner', 'editor', 'mod']);
  await db().update(schema.automodRules).set({ enabled }).where(eq(schema.automodRules.id, id));
  revalidatePath(PATH);
}
