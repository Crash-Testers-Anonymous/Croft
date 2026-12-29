import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { changedServices, forBothArchs, nextVersion, releasedServices } from './plan.mjs';

const services = ['core', 'dashboard', 'tts'];
const next = (commits: string[], files: string[], previous = 'v0.13.1') =>
  nextVersion(previous, commits, files, services);

it('builds what changed: its own package, or something all images share', () => {
  expect(changedServices(services, ['packages/tts/src/queue.ts'])).toEqual(['tts']);
  expect(changedServices(services, ['packages/ttsx/a.ts', 'README.md'])).toEqual([]);
  expect(changedServices(services, ['docs/faq.md'])).toEqual(['dashboard']);
  expect(changedServices(services, ['packages/shared/src/a.ts'])).toEqual(services);
});

it('always builds the dashboard for a release, since it shows the version', () => {
  expect(releasedServices(services, ['tts'], () => true)).toEqual(['dashboard', 'tts']);
  expect(releasedServices(services, [], (s: string) => s !== 'core')).toEqual([
    'core',
    'dashboard',
  ]);
});

it('takes the version from the commits', () => {
  const file = ['packages/core/src/a.ts'];
  expect(next(['fix: a', 'feat(tts): b'], file)).toBe('v0.14.0');
  expect(next(['fix: a'], file)).toBe('v0.13.2');
  expect(next(['chore(deps): newer express'], file)).toBe('v0.13.2');
  expect(next(['feat!: a'], file)).toBe('v0.14.0');
  expect(next(['fix: a\n\nBREAKING CHANGE: b'], file, 'v1.2.3')).toBe('v2.0.0');
});

it('releases nothing for changes that nobody runs', () => {
  expect(next(['ci: faster', 'docs: typo'], ['.github/workflows/ci.yml', 'README.md'])).toBeNull();
  expect(next(['fix: chart'], ['helm/croft/values.yaml'])).toBe('v0.13.2');
});

it('keeps an old image only when it runs on both kinds of processor', () => {
  const image = (...archs: string[]) => ({
    manifests: archs.map((architecture) => ({ platform: { architecture } })),
  });
  expect(forBothArchs(image('amd64', 'arm64', 'unknown'))).toBe(true);
  expect(forBothArchs(image('amd64', 'unknown'))).toBe(false);
  expect(forBothArchs({})).toBe(false);
});

it('Compose, the chart and CI use the same image names', () => {
  const compose = readFileSync('docker-compose.yml', 'utf8');
  const registry = 'ghcr.io/crash-testers-anonymous';
  expect(compose.match(new RegExp(`image: ${registry}/croft-`, 'g'))).toHaveLength(11);
  expect(readFileSync('helm/croft/values.yaml', 'utf8')).toContain(`registry: ${registry}`);
  expect(readFileSync('.github/workflows/ci.yml', 'utf8')).toContain(`${registry}/croft-`);
});
