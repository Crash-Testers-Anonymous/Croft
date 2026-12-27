/**
 * Coverage for resolveSessionPassword()'s restart-nonce logic: validates the
 * DASHBOARD_SESSION_SECRET length guard, that the nonce is created once and then reused (same
 * process), and that a fresh nonce file is picked up correctly on read. The atomic-rename race
 * itself needs a real filesystem to exercise meaningfully (two real processes), which is out of
 * scope for a unit test — this covers the single-process behavior contract instead.
 */
import { existsSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const NONCE_PATH = join(tmpdir(), 'streamtool-dashboard-session-nonce');

function cleanupNonceFile() {
  if (existsSync(NONCE_PATH)) rmSync(NONCE_PATH);
}

describe('resolveSessionPassword', () => {
  // This file deletes NONCE_PATH, so it must never be the one a running dashboard uses.
  it('runs in a temp folder of its own, not the shared one', () => {
    expect(basename(tmpdir())).toMatch(/^streamtool-test-/);
  });

  beforeEach(() => {
    vi.resetModules();
    cleanupNonceFile();
  });

  afterEach(() => {
    delete process.env.DASHBOARD_SESSION_SECRET;
    cleanupNonceFile();
  });

  it('throws when DASHBOARD_SESSION_SECRET is unset', async () => {
    const { resolveSessionPassword } = await import('./session-secret');
    expect(() => resolveSessionPassword()).toThrow(
      'DASHBOARD_SESSION_SECRET must be set to a string of at least 32 characters',
    );
  });

  it('throws when DASHBOARD_SESSION_SECRET is shorter than 32 characters', async () => {
    process.env.DASHBOARD_SESSION_SECRET = 'too-short';
    const { resolveSessionPassword } = await import('./session-secret');
    expect(() => resolveSessionPassword()).toThrow(/at least 32 characters/);
  });

  it('appends a restart nonce to a valid secret, creating the nonce file on first call', async () => {
    process.env.DASHBOARD_SESSION_SECRET = 'x'.repeat(32);
    const { resolveSessionPassword } = await import('./session-secret');
    const password = resolveSessionPassword();
    expect(password.startsWith(`${'x'.repeat(32)}:`)).toBe(true);
    expect(existsSync(NONCE_PATH)).toBe(true);
  });

  it('reuses the same nonce across repeated calls within the same process', async () => {
    process.env.DASHBOARD_SESSION_SECRET = 'y'.repeat(32);
    const { resolveSessionPassword } = await import('./session-secret');
    const first = resolveSessionPassword();
    const second = resolveSessionPassword();
    expect(first).toBe(second);
  });

  it('two different modules reading the same on-disk nonce file derive the same password (simulates the middleware/route-handler split-bundle case)', async () => {
    process.env.DASHBOARD_SESSION_SECRET = 'z'.repeat(32);
    const mod1 = await import('./session-secret');
    const password1 = mod1.resolveSessionPassword();

    vi.resetModules();
    const mod2 = await import('./session-secret');
    const password2 = mod2.resolveSessionPassword();

    expect(password1).toBe(password2);
  });
});
