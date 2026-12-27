/** Settings of the four Twitch tools (table feature_settings). Every default is off or harmless. */
import { type Database, schema } from '@streamtool/db';
import { eq } from 'drizzle-orm';
import { z } from 'zod';

const message = (fallback: string) => z.string().trim().max(400).default(fallback);
const int = (min: number, max: number, fallback: number) =>
  z.coerce.number().int().min(min).max(max).default(fallback);

export const adSettingsSchema = z.object({
  enabled: z.boolean().default(false),
  /** 0 = no warning before the ads. */
  warnSeconds: int(0, 600, 60),
  warnMessage: message('Heads up: ads start in about {seconds} seconds.'),
  startMessage: message('Ads are running for {duration} seconds. Back soon!'),
  endMessage: message('The ads are over, welcome back!'),
});

export const raidSettingsSchema = z.object({
  voteSeconds: int(15, 600, 60),
  voteChoices: int(2, 5, 3),
  announceMessage: message(
    'We are raiding {channel}! https://twitch.tv/{login} Copy the next message and paste it there:',
  ),
  raidMessage: message(
    'PurpleHeart GlitchCat RAID! Sent with love, have a great stream! GlitchCat PurpleHeart',
  ),
});

export const panicSettingsSchema = z.object({
  autoFollows: z.boolean().default(false),
  followThreshold: int(3, 1000, 30),
  followWindowSeconds: int(5, 600, 60),
  autoMessages: z.boolean().default(false),
  messageThreshold: int(3, 1000, 10),
  messageWindowSeconds: int(5, 600, 30),
  messageMinLength: int(4, 500, 12),
  /** Automatic triggers hold off this long after an incoming raid. */
  raidGraceSeconds: int(0, 1800, 300),
  /** How far back before the panic an account still counts as part of the wave. */
  lookbackSeconds: int(30, 1800, 300),
  /** Chat settings to apply on top of Shield Mode. Empty = leave alone. */
  followerOnlyMinutes: z.coerce.number().int().min(0).max(129600).nullable().default(null),
  slowSeconds: z.coerce.number().int().min(3).max(120).nullable().default(null),
  emoteOnly: z.boolean().default(false),
  subscriberOnly: z.boolean().default(false),
  chatMessage: message('Panic mode is on while the mods clean up. Hang tight!'),
});

export const vipSettingsSchema = z.object({
  enabled: z.boolean().default(false),
  slots: int(1, 100, 5),
  defaultMinutes: int(1, 525_600, 1440),
  stacking: z.boolean().default(true),
  /** Longest a stacked VIP may run from now. */
  maxMinutes: int(1, 525_600, 43_200),
  /** A channel point reward with exactly this title grants a temporary VIP. Empty = off. */
  rewardTitle: z.string().trim().max(45).default(''),
});

export type AdSettings = z.infer<typeof adSettingsSchema>;
export type RaidSettings = z.infer<typeof raidSettingsSchema>;
export type PanicSettings = z.infer<typeof panicSettingsSchema>;
export type VipSettings = z.infer<typeof vipSettingsSchema>;

export const SETTINGS_SCHEMAS = {
  ads: adSettingsSchema,
  raid: raidSettingsSchema,
  panic: panicSettingsSchema,
  vip: vipSettingsSchema,
};
export type FeatureName = keyof typeof SETTINGS_SCHEMAS;

export async function readBlob(db: Database, feature: string): Promise<Record<string, unknown>> {
  const [row] = await db
    .select()
    .from(schema.featureSettings)
    .where(eq(schema.featureSettings.feature, feature))
    .limit(1);
  return row?.settings ?? {};
}

export async function writeBlob(
  db: Database,
  feature: string,
  settings: Record<string, unknown>,
): Promise<void> {
  await db
    .insert(schema.featureSettings)
    .values({ feature, settings })
    .onConflictDoUpdate({
      target: schema.featureSettings.feature,
      set: { settings, updatedAt: new Date() },
    });
}

/** The stored values over the defaults; a stored value the schema no longer accepts is dropped. */
export function parseSettings<N extends FeatureName>(
  feature: N,
  stored: Record<string, unknown>,
): z.infer<(typeof SETTINGS_SCHEMAS)[N]> {
  const schemaFor = SETTINGS_SCHEMAS[feature] as z.ZodType;
  const result = schemaFor.safeParse(stored);
  return (result.success ? result.data : schemaFor.parse({})) as z.infer<
    (typeof SETTINGS_SCHEMAS)[N]
  >;
}

export async function getSettings<N extends FeatureName>(db: Database, feature: N) {
  return parseSettings(feature, await readBlob(db, feature));
}

/** Saves the given fields over the current ones. Throws ZodError on a bad value. */
export async function saveSettings<N extends FeatureName>(
  db: Database,
  feature: N,
  patch: Record<string, unknown>,
) {
  const merged = { ...(await getSettings(db, feature)), ...patch };
  const values = (SETTINGS_SCHEMAS[feature] as z.ZodType).parse(merged) as Record<string, unknown>;
  await writeBlob(db, feature, values);
  return values;
}
