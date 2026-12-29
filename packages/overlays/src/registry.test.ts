import { describe, expect, it } from 'vitest';
import { BUILTIN_EVENT_TYPES, DEFAULT_TEST_EVENTS } from './registry.js';

// tip-cup's own StreamEvent allowlist covers the monetary events that drive its internal total
// (cheer/subscribe/donation/...), not the synthesized 'tip-cup.update' pushed to the overlay
// client itself — same pattern resetTipCup already uses via pushToOverlay, which bypasses the
// per-overlay filter entirely for exactly this kind of server-synthesized push. counter.update is
// the same shape: counter's own eventTypes is [] (driven entirely by overlay.trigger commands,
// like media-request).
// bingo.mark is the same shape as counter.update — bingo's own eventTypes is also [].
// queue.update is the same shape too — queue's own eventTypes is also [] (D4, driven entirely by
// queue.join/queue.manage's overlay.trigger pushes).
const SYNTHETIC_PUSH_TYPES = new Set([
  'tip-cup.update',
  'counter.update',
  'bingo.mark',
  'raffle.open',
  'poll.open',
  'queue.update',
  'pokeball.party',
  'departure.show',
  'game-effects.update',
  'catch.spawn',
  'drop.start',
  'avatar.seen',
  'game.state',
  'game.play',
  'fx.start',
  'shoutout.show',
  // The viewer overlays are driven by core's overlay.trigger pushes too.
  'checkin.stamp',
  'lurkers.update',
  'podium.update',
  'walkon.show',
  'subathon.update',
  'goals.update',
  'supporters.update',
  'countdown.update',
  'highlight.show',
  'toy.play',
  'pixel.set',
  'captions.line',
  'now-playing.update',
  'media.play',
  'tts.test',
]);

describe('DEFAULT_TEST_EVENTS', () => {
  it('only fires an event type each overlay actually listens for', () => {
    for (const [name, testEvent] of Object.entries(DEFAULT_TEST_EVENTS)) {
      if (SYNTHETIC_PUSH_TYPES.has(testEvent.type)) continue;
      const allowed = BUILTIN_EVENT_TYPES[name];
      // pushToOverlay bypasses this filter entirely (it's only applied to real StreamEvents in
      // broadcastStreamEvent), but a test event outside the overlay's own allowlist is a sign the
      // mapping is stale/wrong, not a sign it's fine to skip the check.
      expect(allowed === '*' || allowed?.includes(testEvent.type as never)).toBe(true);
    }
  });

  it('has one for every overlay that waits for something: a test button must not do nothing', () => {
    const without = Object.keys(BUILTIN_EVENT_TYPES).filter((name) => !DEFAULT_TEST_EVENTS[name]);
    expect(without).toEqual(['clips', 'credits']); // these play by themselves
  });
});
