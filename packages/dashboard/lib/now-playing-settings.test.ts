import { describe, expect, it, vi } from 'vitest';

vi.mock('@streamtool/shared', () => ({ encryptSecret: (v: string) => `enc(${v})` }));

const { nowPlayingFromForm } = await import('./now-playing-settings');

const form = (values: Record<string, string>) => {
  const data = new FormData();
  for (const [key, value] of Object.entries(values)) data.append(key, value);
  return data;
};

describe('nowPlayingFromForm', () => {
  const saved = {
    apiToken: 'enc(t)',
    navidromeUrl: 'https://music.local',
    navidromePassword: 'enc(p)',
  };

  it('keeps secrets write-only and tied to their server', () => {
    const same = nowPlayingFromForm(form({ navidromeUrl: 'https://music.local/' }), saved);
    expect(same).toMatchObject({ apiToken: 'enc(t)', navidromePassword: 'enc(p)' });
    const other = nowPlayingFromForm(form({ navidromeUrl: 'https://evil.example' }), saved);
    expect(other.navidromePassword).toBe('');
  });
});
