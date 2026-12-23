import { describe, expect, it } from 'vitest';
import { resolveOverlayUrl } from './url.js';

describe('resolveOverlayUrl', () => {
  const base = 'https://overlays.example.test/';

  it('appends the token the overlay WebSocket needs', () => {
    expect(resolveOverlayUrl(base, '/overlays/alert-box', 'a b&c')).toBe(
      'https://overlays.example.test/overlays/alert-box?token=a+b%26c',
    );
  });

  it('keeps existing query params and does not override a token already on the path', () => {
    expect(resolveOverlayUrl(base, '/overlays/chat-box?platforms=twitch', 't')).toBe(
      'https://overlays.example.test/overlays/chat-box?platforms=twitch&token=t',
    );
    expect(resolveOverlayUrl(base, '/overlays/chat-box?token=mine', 't')).toBe(
      'https://overlays.example.test/overlays/chat-box?token=mine',
    );
  });

  it('adds nothing without a token', () => {
    expect(resolveOverlayUrl(base, '/overlays/queue')).toBe(
      'https://overlays.example.test/overlays/queue',
    );
  });

  it('refuses paths that leave the configured origin, so the token is never sent elsewhere', () => {
    expect(resolveOverlayUrl(base, 'https://evil.example.test/x', 't')).toBeNull();
    expect(resolveOverlayUrl(base, '//evil.example.test/x', 't')).toBeNull();
    expect(resolveOverlayUrl('not a url', '/x', 't')).toBeNull();
  });
});
