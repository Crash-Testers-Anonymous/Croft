'use server';

import { randomBytes } from 'node:crypto';
import { schema } from '@streamtool/db';
import { encryptSecret } from '@streamtool/shared';
import { eq } from 'drizzle-orm';
import { revalidatePath } from 'next/cache';
import { requireExactRoles } from '@/lib/authz';
import { db } from '@/lib/db';

const PATH = '/settings';
const ROW_NAME = 'dashboard-settings';
const WATCH_TIME_PLATFORMS = ['twitch', 'youtube', 'tiktok'] as const;

async function getRow() {
  const [row] = await db()
    .select()
    .from(schema.integrations)
    .where(eq(schema.integrations.name, ROW_NAME));
  return row;
}

async function upsertConfig(patch: Record<string, unknown>) {
  const row = await getRow();
  if (row) {
    await db()
      .update(schema.integrations)
      .set({ config: { ...row.config, ...patch }, updatedAt: new Date() })
      .where(eq(schema.integrations.id, row.id));
  } else {
    await db().insert(schema.integrations).values({ name: ROW_NAME, enabled: true, config: patch });
  }
}

export async function saveGeneralSettings(formData: FormData) {
  await requireExactRoles(['owner']);
  const retentionDaysRaw = String(formData.get('retentionDays') ?? '').trim();
  const retentionDays = retentionDaysRaw ? Number(retentionDaysRaw) : undefined;
  const currencyLabel = String(formData.get('currencyLabel') ?? '').trim();
  const votekickThresholdRaw = String(formData.get('votekickThreshold') ?? '').trim();
  const votekickThreshold = votekickThresholdRaw ? Number(votekickThresholdRaw) : undefined;
  const votekickWindowSecondsRaw = String(formData.get('votekickWindowSeconds') ?? '').trim();
  const votekickWindowSeconds = votekickWindowSecondsRaw
    ? Number(votekickWindowSecondsRaw)
    : undefined;
  const votekickTimeoutSecondsRaw = String(formData.get('votekickTimeoutSeconds') ?? '').trim();
  const votekickTimeoutSeconds = votekickTimeoutSecondsRaw
    ? Number(votekickTimeoutSecondsRaw)
    : undefined;
  // Per-platform watch-time accrual rates (points per minute — see packages/core/src/scheduler.ts's
  // WATCHTIME_TICK_MS and repo/settings.ts's getWatchTimeRates). Only stored per-platform when
  // it's a sane non-negative number; an empty/invalid field for a given platform is simply
  // omitted from the map, falling back to core's DEFAULT_POINTS_PER_TICK (1) for that platform —
  // same "don't persist garbage, let the DB-layer default win" convention as retentionDays/
  // votekick above. 0 is intentionally allowed (a streamer disabling accrual for one platform
  // without disabling the others), unlike retentionDays/votekick's `> 0` checks above.
  const watchTimeRatesPerPlatform: Record<string, number> = {};
  for (const platform of WATCH_TIME_PLATFORMS) {
    const raw = String(formData.get(`watchTimeRate_${platform}`) ?? '').trim();
    if (!raw) continue;
    const value = Number(raw);
    if (Number.isFinite(value) && value >= 0) {
      watchTimeRatesPerPlatform[platform] = value;
    }
  }
  const automodWarningsAllowedRaw = String(formData.get('automodWarningsAllowed') ?? '').trim();
  const automodWarningsAllowed = automodWarningsAllowedRaw
    ? Number(automodWarningsAllowedRaw)
    : undefined;
  await upsertConfig({
    chatLoggingEnabled: formData.get('chatLoggingEnabled') === 'on',
    eventLoggingEnabled: formData.get('eventLoggingEnabled') === 'on',
    // Only stored when it's a sane positive number — an empty/invalid field falls back to
    // core's DEFAULT_RETENTION_DAYS (see packages/core/src/scheduler.ts) rather than persisting
    // 0 or NaN and accidentally pruning everything on the next sweep.
    ...(retentionDays !== undefined && Number.isFinite(retentionDays) && retentionDays > 0
      ? { retentionDays }
      : {}),
    // Empty falls back to core's getCurrencyLabel default ('points') the same way — never
    // persist a blank label that'd render as "You have 40 ." in every points.* chat command.
    ...(currencyLabel ? { currencyLabel } : {}),
    // Same "empty/invalid falls back to core's own default" convention as retentionDays above —
    // see repo/settings.ts's getVotekickSettings for the actual defaults (5 votes / 60s / 600s).
    ...(votekickThreshold !== undefined &&
    Number.isFinite(votekickThreshold) &&
    votekickThreshold > 0
      ? { votekickThreshold }
      : {}),
    ...(votekickWindowSeconds !== undefined &&
    Number.isFinite(votekickWindowSeconds) &&
    votekickWindowSeconds > 0
      ? { votekickWindowMs: votekickWindowSeconds * 1000 }
      : {}),
    ...(votekickTimeoutSeconds !== undefined &&
    Number.isFinite(votekickTimeoutSeconds) &&
    votekickTimeoutSeconds > 0
      ? { votekickTimeoutSeconds }
      : {}),
    watchTimeRatesPerPlatform,
    // Same "empty/invalid falls back to core's own default" convention — see
    // repo/settings.ts's getAutomodWarningSettings (default 3).
    ...(automodWarningsAllowed !== undefined &&
    Number.isFinite(automodWarningsAllowed) &&
    automodWarningsAllowed > 0
      ? { automodWarningsAllowed }
      : {}),
    ollamaUrl: String(formData.get('ollamaUrl') ?? ''),
    publicApiBaseUrl: String(formData.get('publicApiBaseUrl') ?? ''),
  });
  revalidatePath(PATH);
}

export async function rotatePublicApiToken() {
  await requireExactRoles(['owner']);
  const token = randomBytes(32).toString('base64');
  await upsertConfig({ publicApiServiceToken: encryptSecret(token) });
  revalidatePath(PATH);
  return token;
}

export async function saveYoutubeShortsSetting(formData: FormData) {
  await requireExactRoles(['owner']);
  const youtubeShortsBroadcastId = String(formData.get('youtubeShortsBroadcastId') ?? '').trim();
  await upsertConfig({
    youtubeShortsBroadcastId: youtubeShortsBroadcastId || null,
  });
  revalidatePath(PATH);
}

function parseAliases(raw: string): string[] {
  return raw
    .split(/[,\s]+/)
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
}

export async function saveRafflePollAliases(formData: FormData) {
  await requireExactRoles(['owner']);
  const raffleEnterAliases = parseAliases(String(formData.get('raffleEnterAliases') ?? ''));
  const pollVoteAliases = parseAliases(String(formData.get('pollVoteAliases') ?? ''));
  await upsertConfig({
    raffleEnterAliases: raffleEnterAliases.length > 0 ? raffleEnterAliases : ['enter'],
    pollVoteAliases: pollVoteAliases.length > 0 ? pollVoteAliases : ['vote'],
  });
  revalidatePath(PATH);
}
