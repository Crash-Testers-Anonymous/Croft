/**
 * Crowd Control PubSub message parsing (`parseEffectRequest`) plus the module's
 * enable/disable/isConnected lifecycle. Mocks the `ws` package entirely — no real
 * network/websocket calls, same approach as patreon.test.ts's HMAC-focused unit tests but for
 * this integration's connection lifecycle too, since (unlike patreon) there's no webhook route to
 * test in isolation from the socket.
 */
import { EventEmitter } from 'node:events';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { IntegrationDeps } from '../types.js';

class FakeWebSocket extends EventEmitter {
  static OPEN = 1;
  static instances: FakeWebSocket[] = [];
  readyState = FakeWebSocket.OPEN;
  sent: string[] = [];
  terminated = false;
  closed = false;

  constructor(
    public url: string,
    public options?: Record<string, unknown>,
  ) {
    super();
    FakeWebSocket.instances.push(this);
  }

  send(data: string) {
    this.sent.push(data);
  }

  close() {
    this.closed = true;
    this.emit('close');
  }

  terminate() {
    this.terminated = true;
    this.emit('close');
  }
}

vi.mock('ws', () => ({ WebSocket: FakeWebSocket }));

const { crowdcontrolModule, parseEffectRequest } = await import('./crowdcontrol.js');

function deps(config: Record<string, unknown>): IntegrationDeps {
  return {
    db: {} as IntegrationDeps['db'],
    config,
    publish: vi.fn().mockResolvedValue(undefined),
    redis: {} as IntegrationDeps['redis'],
  };
}

const EFFECT_REQUEST_MESSAGE = {
  domain: 'pub',
  type: 'effect-request',
  payload: {
    effect: {
      effectID: 'freeze',
      name: "Can't Move",
      type: 'game',
      category: ['Movement'],
    },
    target: { ccUID: 'ccuid-target', name: 'streamer', originID: '111' },
    requester: {
      ccUID: 'ccuid-01gyb4k468pg3zn56ve3hx3qbg',
      name: 'lexikiq',
      originID: '106025167',
      image: 'https://example.com/avatar.png',
    },
    sourceDetails: { type: 'twitch-channel-reward' },
    quantity: 1,
    requestID: '968b64c6-c65f-4e42-85b0-e9ff868309a4',
    timestamp: 1725981424721,
  },
};

describe('parseEffectRequest', () => {
  it('extracts a StreamEvent-shaped result from a pub/effect-request message', () => {
    const result = parseEffectRequest(EFFECT_REQUEST_MESSAGE);
    expect(result).toEqual({
      source: {
        userId: 'ccuid-01gyb4k468pg3zn56ve3hx3qbg',
        username: 'lexikiq',
        displayName: 'lexikiq',
        avatarUrl: 'https://example.com/avatar.png',
      },
      data: {
        effectId: 'freeze',
        effectName: "Can't Move",
        effectType: 'game',
        category: ['Movement'],
        quantity: 1,
        requestId: '968b64c6-c65f-4e42-85b0-e9ff868309a4',
        sourceType: 'twitch-channel-reward',
        timestamp: 1725981424721,
      },
    });
  });

  it('falls back to target when requester is omitted (anonymous purchase)', () => {
    const { requester: _requester, ...rest } = EFFECT_REQUEST_MESSAGE.payload;
    const result = parseEffectRequest({
      domain: 'pub',
      type: 'effect-request',
      payload: rest,
    });
    expect(result?.source.userId).toBe('ccuid-target');
    expect(result?.source.username).toBe('streamer');
  });

  it('handles a { public, sort } effect name object, not just a plain string', () => {
    const result = parseEffectRequest({
      domain: 'pub',
      type: 'effect-request',
      payload: {
        ...EFFECT_REQUEST_MESSAGE.payload,
        effect: { effectID: 'freeze', name: { public: 'Freeze Player', sort: 'aaa' } },
      },
    });
    expect(result?.data.effectName).toBe('Freeze Player');
  });

  it('ignores non-pub-domain messages (e.g. direct/subscription-result)', () => {
    expect(
      parseEffectRequest({
        domain: 'direct',
        type: 'subscription-result',
        payload: { success: ['pub/ccuid-x'], failure: [] },
      }),
    ).toBeNull();
  });

  it('ignores pub-domain messages of a different type (e.g. effect-success/effect-refund)', () => {
    expect(parseEffectRequest({ domain: 'pub', type: 'effect-success', payload: {} })).toBeNull();
  });

  it('returns null for a malformed / non-object message', () => {
    expect(parseEffectRequest(null)).toBeNull();
    expect(parseEffectRequest('not an object')).toBeNull();
    expect(parseEffectRequest({ domain: 'pub', type: 'effect-request' })).toBeNull();
  });
});

describe('crowdcontrolModule (connection lifecycle)', () => {
  beforeEach(() => {
    FakeWebSocket.instances = [];
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('does not connect when ccUID is not configured', async () => {
    const instance = crowdcontrolModule.create(deps({}));
    await instance.enable({});
    expect(FakeWebSocket.instances).toHaveLength(0);
    expect(instance.isConnected()).toBe(false);
  });

  it('connects to the fixed PubSub URL and sends a subscribe request for the configured ccUID on open', async () => {
    const instance = crowdcontrolModule.create(deps({ ccUID: 'ccuid-01gyb4k468pg3zn56ve3hx3qbg' }));
    await instance.enable({});
    expect(FakeWebSocket.instances).toHaveLength(1);
    const ws = FakeWebSocket.instances[0];
    expect(ws.url).toBe('wss://pubsub.crowdcontrol.live/');

    ws.emit('open');
    expect(instance.isConnected()).toBe(true);
    expect(ws.sent).toEqual([
      JSON.stringify({
        action: 'subscribe',
        data: { topics: ['pub/ccuid-01gyb4k468pg3zn56ve3hx3qbg'] },
      }),
    ]);
  });

  it('publishes a crowdcontrol.effect StreamEvent when an effect-request message arrives', async () => {
    const publish = vi.fn().mockResolvedValue(undefined);
    const testDeps = deps({ ccUID: 'ccuid-target' });
    testDeps.publish = publish;
    const instance = crowdcontrolModule.create(testDeps);
    await instance.enable({});
    const ws = FakeWebSocket.instances[0];
    ws.emit('open');

    ws.emit('message', Buffer.from(JSON.stringify(EFFECT_REQUEST_MESSAGE)));

    expect(publish).toHaveBeenCalledWith(
      expect.objectContaining({
        platform: 'crowdcontrol',
        type: 'crowdcontrol.effect',
        source: expect.objectContaining({ username: 'lexikiq' }),
        data: expect.objectContaining({ effectId: 'freeze' }),
      }),
    );
  });

  it('does not publish for non-effect-request messages (e.g. subscription-result)', async () => {
    const publish = vi.fn().mockResolvedValue(undefined);
    const testDeps = deps({ ccUID: 'ccuid-target' });
    testDeps.publish = publish;
    const instance = crowdcontrolModule.create(testDeps);
    await instance.enable({});
    const ws = FakeWebSocket.instances[0];
    ws.emit('open');

    ws.emit(
      'message',
      Buffer.from(
        JSON.stringify({
          domain: 'direct',
          type: 'subscription-result',
          payload: { success: ['pub/ccuid-target'], failure: [] },
        }),
      ),
    );

    expect(publish).not.toHaveBeenCalled();
  });

  it('ignores unparseable (non-JSON) messages instead of throwing', async () => {
    const instance = crowdcontrolModule.create(deps({ ccUID: 'ccuid-target' }));
    await instance.enable({});
    const ws = FakeWebSocket.instances[0];
    ws.emit('open');
    expect(() => ws.emit('message', Buffer.from('not json'))).not.toThrow();
  });

  it('responds to a pong message by clearing the awaiting-pong flag (no direct assertion needed beyond no throw/terminate)', async () => {
    const instance = crowdcontrolModule.create(deps({ ccUID: 'ccuid-target' }));
    await instance.enable({});
    const ws = FakeWebSocket.instances[0];
    ws.emit('open');
    ws.emit('message', Buffer.from(JSON.stringify({ type: 'pong' })));
    expect(ws.terminated).toBe(false);
  });

  it('reconnects after a close while running', async () => {
    vi.useFakeTimers();
    const instance = crowdcontrolModule.create(deps({ ccUID: 'ccuid-target' }));
    await instance.enable({});
    expect(FakeWebSocket.instances).toHaveLength(1);

    FakeWebSocket.instances[0].emit('close');
    expect(instance.isConnected()).toBe(false);

    await vi.advanceTimersByTimeAsync(5000);
    expect(FakeWebSocket.instances).toHaveLength(2);
  });

  it('does not reconnect after close once disabled', async () => {
    vi.useFakeTimers();
    const instance = crowdcontrolModule.create(deps({ ccUID: 'ccuid-target' }));
    await instance.enable({});
    await instance.disable();
    expect(instance.isConnected()).toBe(false);

    await vi.advanceTimersByTimeAsync(10_000);
    // disable() itself closes the socket (which would normally schedule a
    // reconnect) — running=false must suppress that.
    expect(FakeWebSocket.instances).toHaveLength(1);
  });

  it('disable() closes the socket and marks disconnected', async () => {
    const instance = crowdcontrolModule.create(deps({ ccUID: 'ccuid-target' }));
    await instance.enable({});
    const ws = FakeWebSocket.instances[0];
    ws.emit('open');
    expect(instance.isConnected()).toBe(true);

    await instance.disable();
    expect(ws.closed).toBe(true);
    expect(instance.isConnected()).toBe(false);
  });
});
