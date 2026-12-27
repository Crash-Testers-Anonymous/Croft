import { ANY_REPLY, type EffectDefinition } from '@streamtool/shared/game-effects';

/** What core's GET /game-effects answers (packages/core/src/routes/game-effects.ts). */
export interface EffectRow {
  id: number;
  key: string;
  name: string;
  description: string;
  kind: 'good' | 'bad' | 'neutral';
  enabled: boolean;
  pricePoints: number | null;
  priceBits: number | null;
  priceTip: number | null;
  rewardTitle: string | null;
  giftName: string | null;
  onSub: boolean;
  onGiftSubs: number | null;
  cooldownSeconds: number;
  durationSeconds: number;
  viewerLimit: number | null;
  minLevel: string;
  guestAllowed: boolean;
  values: Record<string, string | number>;
  /** Written by the streamer (or brought by a mod), so its commands can be edited. */
  own: boolean;
  definition: EffectDefinition | null;
}

export interface GameRow {
  id: number;
  packId: string;
  name: string;
  connector: 'minecraft' | 'rcon' | 'mod' | 'keys';
  connectorRef: string | null;
  playerName: string | null;
  hasToken: boolean;
  link: { name: string; since: string } | null;
}

export interface RequestRow {
  id: number;
  effectName: string;
  shownName: string;
  platform: string;
  guestId: number | null;
  method: string;
  paidAmount: number;
  status: string;
  starting: boolean;
  undoing: boolean;
  error: string | null;
  refundState: string;
  refundKind: string | null;
  refundPoints: number | null;
  createdAt: string;
  endsAt: string | null;
}

export interface GuestRow {
  id: number;
  login: string;
  name: string;
  playerName: string | null;
  regular: boolean;
  active: boolean;
  removing: boolean;
  signedIn: boolean;
  signInError: string | null;
  inviteOpenUntil: string | null;
  startedAt: string;
}

export interface GameEffectsState {
  settings: {
    enabled: boolean;
    paused: boolean;
    allowOffline: boolean;
    activeGameId: number | null;
    target: 'me' | 'guest' | 'both';
    maxParallel: number;
    maxQueue: number;
    maxWaitSeconds: number;
    pointsPerBit: number;
    pointsPerTip: number;
    pointsPerSub: number;
    chatReplies: boolean;
    publicUrl: string | null;
  };
  live: boolean;
  canReturnChannelPoints: boolean;
  packs: Array<{
    id: string;
    name: string;
    connector: string;
    note?: string;
    playerHelp: string;
    needsPlayer: boolean;
    effects: number;
  }>;
  games: GameRow[];
  effects: EffectRow[];
  requests: RequestRow[];
  guests: GuestRow[];
  totals: Array<{
    guestId: number | null;
    effects: number;
    points: number;
    bits: number;
    tips: number;
    channelPoints: number;
    subs: number;
  }>;
  blocks: Array<{ id: number; platform: string; username: string; until: string | null }>;
}

/** Empty means "not for sale with this". */
export function numberOrNull(raw: unknown): number | null {
  const text = String(raw ?? '').trim();
  return text === '' ? null : Number(text);
}

export function textOrNull(raw: unknown): string | null {
  return String(raw ?? '').trim() || null;
}

/** core answers problems as {"error": "..."}; anything else gets one general sentence. */
export function problemText(body: string): string {
  try {
    const { error, details } = JSON.parse(body);
    const fields = Object.entries(details?.fieldErrors ?? {}).map(
      ([field, why]) => `${field}: ${(why as string[]).join(', ')}`,
    );
    if (fields.length > 0) return fields.join('. ');
    if (typeof error === 'string') return error;
  } catch {
    // not JSON
  }
  return 'That did not work. Is core running?';
}

/** The effect form's fields as core wants them. `values` holds the streamer's own numbers. */
export function effectPatch(form: FormData, definition: EffectDefinition | null) {
  const values: Record<string, string | number> = {};
  for (const param of definition?.params ?? []) {
    const raw = form.get(`value.${param.name}`);
    if (raw === null || raw === '') continue;
    values[param.name] = param.type === 'int' ? Number(raw) : String(raw);
  }
  return {
    pricePoints: numberOrNull(form.get('pricePoints')),
    priceBits: numberOrNull(form.get('priceBits')),
    priceTip: numberOrNull(form.get('priceTip')),
    rewardTitle: textOrNull(form.get('rewardTitle')),
    giftName: textOrNull(form.get('giftName')),
    onSub: form.get('onSub') === 'on',
    onGiftSubs: numberOrNull(form.get('onGiftSubs')),
    cooldownSeconds: Number(form.get('cooldownSeconds') || 0),
    durationSeconds: Number(form.get('durationSeconds') || 0),
    viewerLimit: numberOrNull(form.get('viewerLimit')),
    minLevel: String(form.get('minLevel') ?? 'everyone'),
    guestAllowed: form.get('guestAllowed') === 'on',
    values,
  };
}

/** One line in a textarea is one command; an optional expected reply stands after " => ". */
export function commandLines(raw: unknown): Array<{ run: string; ok: string }> {
  return String(raw ?? '')
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => {
      const at = line.lastIndexOf(' => ');
      return at === -1
        ? { run: line, ok: ANY_REPLY }
        : { run: line.slice(0, at).trim(), ok: line.slice(at + 4).trim() };
    });
}

/** "c 200", "left" (held for the whole length): one key per line. */
export function keyLines(raw: unknown): Array<{ key: string; holdMs?: number }> {
  return String(raw ?? '')
    .split('\n')
    .map((line) => line.trim().toLowerCase())
    .filter(Boolean)
    .map((line) => {
      const [key, hold] = line.split(/\s+/);
      return hold ? { key, holdMs: Number(hold) } : { key };
    });
}
