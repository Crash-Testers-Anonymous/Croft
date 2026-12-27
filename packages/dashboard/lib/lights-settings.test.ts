import { describe, expect, it, vi } from 'vitest';

vi.mock('@streamtool/shared', async (original) => ({
  ...(await original<typeof import('@streamtool/shared')>()),
  encryptSecret: (v: string) => `enc(${v})`,
}));

const { lightsConfigFromForm } = await import('./lights-settings');

const form = (values: Record<string, string>) => {
  const data = new FormData();
  for (const [key, value] of Object.entries(values)) data.append(key, value);
  return data;
};

describe('lightsConfigFromForm', () => {
  const saved = { url: 'http://ha.local:8123', accessToken: 'enc(old)' };

  it('keeps the token for the same server only', () => {
    expect(lightsConfigFromForm(form({ url: saved.url }), saved).accessToken).toBe('enc(old)');
    expect(lightsConfigFromForm(form({ url: 'http://evil.example' }), saved).accessToken).toBe('');
    expect(
      lightsConfigFromForm(form({ url: 'http://b.example', accessToken: 'new' }), saved)
        .accessToken,
    ).toBe('enc(new)');
  });

  it('refuses other URL schemes', () => {
    expect(lightsConfigFromForm(form({ url: 'file:///etc' }), saved).url).toBe('');
  });
});
