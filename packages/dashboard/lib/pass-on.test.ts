import { afterEach, expect, it, vi } from 'vitest';
import { passOnTo } from './pass-on';

afterEach(() => vi.unstubAllEnvs());
const to = (path: string) => passOnTo(new URL(path, 'https://croft.example.com'))?.href ?? null;

it('passes on what an overlay loads, and keeps the pages of the dashboard', () => {
  vi.stubEnv('OVERLAYS_URL', 'http://o:4007');
  expect(to('/overlays/boss?token=x')).toBe('http://o:4007/overlays/boss?token=x');
  expect(to('/overlays/boss/ws?token=x')).toBe('http://o:4007/overlays/boss/ws?token=x');
  expect(to('/now-playing/track')).toBe('http://o:4007/now-playing/track');
  expect(to('/games.css')).toBe('http://o:4007/games.css');
  for (const own of ['/overlays', '/now-playing', '/', '/games', '/login', '/overlays-x/a']) {
    expect(to(own)).toBeNull();
  }
});

it('never lets a path name another server', () => {
  vi.stubEnv('OVERLAYS_URL', 'http://o:4007');
  for (const path of [
    '/overlays//evil.example/x',
    '/overlays/@evil.example',
    '/overlays/%2f%2fevil.example',
  ]) {
    expect(new URL(to(path) as string).host).toBe('o:4007');
  }
});

it('passes the pages of viewers on when there is a public API', () => {
  expect(to('/leaderboard')).toBeNull();
  vi.stubEnv('PUBLIC_API_URL', 'http://p:4008');
  expect(to('/leaderboard')).toBe('http://p:4008/leaderboard');
  expect(to('/guest/abc')).toBe('http://p:4008/guest/abc');
  expect(to('/menu')).toBeNull(); // not /me
});

it('passes the heart rate app on, and nothing else of that service', () => {
  vi.stubEnv('INTEGRATIONS_URL', 'http://i:4004');
  expect(to('/api/heart-rate')).toBe('http://i:4004/integrations/heartrate/webhook');
  expect(to('/api/heart-rate/x')).toBeNull();
  expect(to('/integrations/kofi/webhook')).toBeNull();
});
