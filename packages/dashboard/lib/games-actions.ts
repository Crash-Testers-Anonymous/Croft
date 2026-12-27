'use server';

import {
  exactPattern,
  GAME_IDS,
  GAMES,
  type GameId,
  isGameId,
  type WheelEntry,
} from '@streamtool/shared/games';
import { revalidatePath } from 'next/cache';
import { requireRole } from '@/lib/authz';
import { core } from '@/lib/core';

function known(game: string): GameId {
  if (!isGameId(game)) throw new Error('Unknown game.');
  return game;
}

/** core answers refusals with `{ ok: false, error }` and a 409; show its wording. */
async function refusable<T>(call: Promise<T>): Promise<T> {
  try {
    return await call;
  } catch (err) {
    const message = err instanceof Error ? err.message : '';
    let reason: string | undefined;
    try {
      reason = (JSON.parse(message) as { error?: string }).error;
    } catch {
      // not JSON: pass the original on
    }
    throw reason ? new Error(reason) : err;
  }
}

/** Toggle passes a number, so the switch is addressed by the game's position in GAME_IDS. */
export async function toggleGame(index: number, on: boolean) {
  await requireRole('editor');
  await core.put(`/games/${known(GAME_IDS[index])}`, { enabled: on });
  revalidatePath('/games');
  revalidatePath('/wheel');
}

export async function saveGameSettings(game: string, formData: FormData) {
  await requireRole('editor');
  const id = known(game);
  const values: Record<string, number> = {};
  for (const field of GAMES[id].fields) {
    const raw = formData.get(field.key);
    if (raw !== null && raw !== '') values[field.key] = Number(raw);
  }
  const patch: Record<string, unknown> = { values };
  if (id === 'emote') {
    // One "name url" per line.
    patch.emotes = String(formData.get('emotes') ?? '')
      .split('\n')
      .map((line) => line.trim())
      .filter(Boolean)
      .map((line) => {
        const [name, url, extra] = line.split(/\s+/);
        if (!url || extra || !/^https?:\/\//.test(url)) {
          throw new Error(`Custom emotes are "name https://address", one per line. Got: ${line}`);
        }
        return { name, url };
      });
  }
  await refusable(core.put(`/games/${id}`, patch));
  revalidatePath('/games');
  revalidatePath('/wheel');
}

export async function startGame(game: string, formData: FormData) {
  await requireRole('editor');
  await refusable(
    core.post(`/games/${known(game)}/start`, { name: String(formData.get('name') ?? '') }),
  );
  revalidatePath('/games');
}

export async function stopGame(game: string) {
  await requireRole('editor');
  await core.post(`/games/${known(game)}/cancel`, {});
  revalidatePath('/games');
  revalidatePath('/wheel');
}

export interface WheelInput {
  name: string;
  source: 'entries' | 'raffle';
  entries: WheelEntry[];
  actionId: number | null;
}

export async function saveWheel(id: number | null, wheel: WheelInput) {
  await requireRole('editor');
  const body = { ...wheel, entries: wheel.entries.filter((e) => e.label.trim()) };
  await refusable(
    id === null ? core.post('/wheels', body) : core.put(`/wheels/${Number(id)}`, body),
  );
  revalidatePath('/wheel');
}

export async function deleteWheel(id: number) {
  await requireRole('editor');
  await core.del(`/wheels/${Number(id)}`);
  revalidatePath('/wheel');
}

export async function spinWheelNow(id: number) {
  await requireRole('editor');
  await refusable(core.post(`/wheels/${Number(id)}/spin`, {}));
  revalidatePath('/wheel');
}

/** Makes the action and trigger that spin a wheel when a channel-point reward is redeemed. */
export async function createWheelReward(wheelName: string, formData: FormData) {
  await requireRole('editor');
  const reward = String(formData.get('reward') ?? '').trim();
  if (!reward) throw new Error("Type the reward's name exactly as it is on Twitch.");
  const action = await core.post<{ id: number }>('/actions', {
    name: `Spin ${wheelName} (${reward})`,
    enabled: true,
  });
  await core.put(`/actions/${action.id}/trigger`, {
    triggerType: 'event',
    conditionTree: {
      kind: 'and',
      children: [
        { kind: 'clause', clause: { kind: 'eventType', values: ['redeem'] } },
        {
          kind: 'clause',
          // The whole title: "Spin" must not also answer to "Spin the other wheel".
          clause: {
            kind: 'regex',
            field: 'rewardTitle',
            pattern: exactPattern(reward),
            flags: 'i',
          },
        },
      ],
    },
    cooldownMs: 0,
    cooldownScope: 'global',
  });
  await core.put(`/actions/${action.id}/steps`, {
    steps: [{ stepType: 'wheel.spin', params: { wheel: wheelName } }],
  });
  revalidatePath('/actions');
}
