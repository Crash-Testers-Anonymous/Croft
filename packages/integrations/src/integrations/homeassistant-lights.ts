/**
 * The light effect engine: remember how the chosen lights look, change them, put them back. The
 * memory lives in Postgres, so a restart in the middle of an effect still restores the room.
 * Only light.turn_on / light.turn_off on the chosen entities are ever called; no HA scenes, which
 * could reach entities the streamer did not pick.
 */
import { colourToRgb, type LightEffect } from '@streamtool/shared';

export interface HaState {
  state: string;
  attributes: Record<string, unknown>;
}

export interface HaClient {
  /** null when Home Assistant does not know the entity. */
  getState(entityId: string): Promise<HaState | null>;
  turnOn(entityId: string, data: Record<string, unknown>): Promise<void>;
  turnOff(entityId: string): Promise<void>;
  listLights(): Promise<{ id: string; name: string }[]>;
}

const REQUEST_TIMEOUT_MS = 5_000;

/** Plain fetch: Home Assistant is on the LAN, which guardedFetch blocks. Redirects are refused so
 * the token never follows one to another host. */
export function haClient(url: string, token: string): HaClient {
  const base = new URL(url);
  if (base.protocol !== 'http:' && base.protocol !== 'https:') {
    throw new Error('Home Assistant URL must start with http:// or https://');
  }
  const root = url.replace(/\/+$/, '');

  async function request(path: string, body?: unknown): Promise<Response> {
    const res = await fetch(`${root}${path}`, {
      method: body === undefined ? 'GET' : 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
      redirect: 'error',
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    if (!res.ok && res.status !== 404) throw new Error(`Home Assistant answered ${res.status}`);
    return res;
  }

  async function service(name: string, data: Record<string, unknown>): Promise<void> {
    const res = await request(`/api/services/light/${name}`, data);
    if (!res.ok) throw new Error(`Home Assistant answered ${res.status}`);
  }

  return {
    async getState(entityId) {
      const res = await request(`/api/states/${encodeURIComponent(entityId)}`);
      return res.status === 404 ? null : ((await res.json()) as HaState);
    },
    turnOn: (entityId, data) => service('turn_on', { ...data, entity_id: entityId }),
    turnOff: (entityId) => service('turn_off', { entity_id: entityId }),
    async listLights() {
      const res = await request('/api/states');
      if (!res.ok) throw new Error(`Home Assistant answered ${res.status}`);
      const states = (await res.json()) as (HaState & { entity_id: string })[];
      return states
        .filter((s) => s.entity_id.startsWith('light.'))
        .map((s) => ({
          id: s.entity_id,
          name: String(s.attributes.friendly_name ?? s.entity_id),
        }));
    },
  };
}

export interface SavedLight {
  entityId: string;
  on: boolean;
  /** turn_on data that reproduces the look. */
  data: Record<string, unknown>;
  modes: string[];
}

export interface Snapshot {
  lights: SavedLight[];
  takenAt: number;
  restoreAt: number;
}

export interface SnapshotStore {
  load(): Promise<Snapshot | null>;
  save(snapshot: Snapshot): Promise<void>;
  clear(): Promise<void>;
}

const COLOUR_ATTRIBUTE: Record<string, string> = {
  color_temp: 'color_temp_kelvin',
  hs: 'hs_color',
  rgb: 'rgb_color',
  rgbw: 'rgbw_color',
  rgbww: 'rgbww_color',
  xy: 'xy_color',
};

export function captureLight(entityId: string, state: HaState): SavedLight {
  const a = state.attributes;
  const data: Record<string, unknown> = {};
  if (typeof a.brightness === 'number') data.brightness = a.brightness;
  const attribute = COLOUR_ATTRIBUTE[String(a.color_mode)];
  if (attribute && a[attribute] != null) data[attribute] = a[attribute];
  if (typeof a.effect === 'string' && !['', 'none', 'off'].includes(a.effect.toLowerCase())) {
    data.effect = a.effect;
  }
  const modes = Array.isArray(a.supported_color_modes) ? a.supported_color_modes.map(String) : [];
  return { entityId, on: state.state === 'on', data, modes };
}

/** What a light can take of an effect: on/off plugs get neither brightness nor colour. */
function effectData(light: SavedLight, effect: LightEffect): Record<string, unknown> {
  if (light.modes.length > 0 && light.modes.every((m) => m === 'onoff')) return {};
  const data: Record<string, unknown> = { brightness_pct: effect.brightness };
  const colourless = ['onoff', 'brightness'];
  if (!light.modes.length || light.modes.some((m) => !colourless.includes(m))) {
    data.rgb_color = colourToRgb(effect.colour);
  }
  return data;
}

/** Longest the lights stay away from their own look, however many events pile up. */
export const MAX_HOLD_MS = 10 * 60_000;
export const FLASH_MS = 750;
const RETRY_MS = 30_000;
const GIVE_UP_MS = 60 * 60_000;

export class LightController {
  private queue: Promise<unknown> = Promise.resolve();
  private restoreTimer: NodeJS.Timeout | undefined;
  private flashTimer: NodeJS.Timeout | undefined;

  constructor(
    private readonly client: () => HaClient,
    private readonly store: SnapshotStore,
    private readonly chosen: () => string[],
    private readonly warn: (message: string, error?: unknown) => void,
  ) {}

  /** One thing at a time, so a restore never overtakes the effect it has to undo. */
  private run<T>(task: () => Promise<T>): Promise<T> {
    const next = this.queue.then(task);
    this.queue = next.catch(() => undefined);
    return next;
  }

  effect(effect: LightEffect): Promise<void> {
    return this.run(() => this.start(effect));
  }

  restore(): Promise<void> {
    return this.run(() => this.putBack());
  }

  /** After a restart: finish whatever was left over. */
  recover(): Promise<void> {
    return this.run(async () => {
      const snapshot = await this.store.load();
      if (!snapshot) return;
      if (snapshot.restoreAt <= Date.now()) await this.putBack();
      else this.restoreIn(snapshot.restoreAt - Date.now());
    });
  }

  private restoreIn(ms: number): void {
    clearTimeout(this.restoreTimer);
    this.restoreTimer = setTimeout(
      () => {
        this.restore().catch((err) => {
          this.warn('restoring the lights failed, retrying', err);
          this.restoreIn(RETRY_MS);
        });
      },
      Math.max(0, ms),
    );
    this.restoreTimer.unref?.();
  }

  private stopFlashing(): void {
    clearInterval(this.flashTimer);
    this.flashTimer = undefined;
  }

  private async start(effect: LightEffect): Promise<void> {
    const chosen = this.chosen();
    if (!chosen.length) throw new Error('No lights are chosen');
    const client = this.client();
    const now = Date.now();
    const snapshot = (await this.store.load()) ?? { lights: [], takenAt: now, restoreAt: now };
    // Left over from a failed restore: the saved look is still the right one, the clock is not.
    if (snapshot.restoreAt < now) snapshot.takenAt = now;

    const known = new Set(snapshot.lights.map((l) => l.entityId));
    for (const entityId of chosen.filter((id) => !known.has(id))) {
      try {
        const state = await client.getState(entityId);
        // An unavailable light cannot be remembered, so it is left alone.
        if (state?.state === 'on' || state?.state === 'off') {
          snapshot.lights.push(captureLight(entityId, state));
        }
      } catch (err) {
        this.warn(`could not read ${entityId}`, err);
      }
    }
    const targets = snapshot.lights.filter((l) => chosen.includes(l.entityId));
    if (!targets.length) throw new Error('None of the chosen lights are available');

    snapshot.restoreAt = Math.min(
      Math.max(snapshot.restoreAt, now + effect.seconds * 1000),
      snapshot.takenAt + MAX_HOLD_MS,
    );
    await this.store.save(snapshot); // before touching anything
    this.restoreIn(snapshot.restoreAt - now);

    const show = (on: boolean) =>
      Promise.all(
        targets.map((light) =>
          (on
            ? client.turnOn(light.entityId, effectData(light, effect))
            : client.turnOff(light.entityId)
          ).catch((err) => this.warn(`could not change ${light.entityId}`, err)),
        ),
      );
    this.stopFlashing();
    await show(true);
    if (effect.mode !== 'flash') return;
    let on = true;
    const until = now + effect.seconds * 1000;
    this.flashTimer = setInterval(() => {
      if (Date.now() >= until) {
        this.stopFlashing();
        return;
      }
      on = !on;
      const next = on;
      const timer = this.flashTimer;
      // Skipped if a restore or a newer effect has taken over while this waited its turn.
      void this.run(async () => {
        if (this.flashTimer === timer) await show(next);
      });
    }, FLASH_MS);
    this.flashTimer.unref?.();
  }

  private async putBack(): Promise<void> {
    this.stopFlashing();
    clearTimeout(this.restoreTimer);
    const snapshot = await this.store.load();
    if (!snapshot) return;
    const client = this.client();
    const left: SavedLight[] = [];
    for (const light of snapshot.lights) {
      try {
        const state = await client.getState(light.entityId);
        if (!state) continue; // removed from Home Assistant: nothing to restore
        if (state.state === 'unavailable') left.push(light);
        else if (light.on) await client.turnOn(light.entityId, light.data);
        else await client.turnOff(light.entityId);
      } catch (err) {
        this.warn(`could not restore ${light.entityId}`, err);
        left.push(light);
      }
    }
    if (left.length && Date.now() - snapshot.takenAt < GIVE_UP_MS) {
      await this.store.save({ ...snapshot, lights: left, restoreAt: Date.now() });
      this.restoreIn(RETRY_MS);
      return;
    }
    if (left.length) this.warn(`giving up restoring ${left.map((l) => l.entityId).join(', ')}`);
    await this.store.clear();
  }
}
