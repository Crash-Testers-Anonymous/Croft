import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Database } from '@streamtool/db';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { loadPlugins } from './discovery.js';
import { actionStepRegistry } from './registry.js';

function sha256(contents: string): string {
  return createHash('sha256').update(contents).digest('hex');
}

/** Fake Database whose .insert(table).values(v).onConflictDoUpdate(...).returning() always
 * reports the plugin as enabled — enough to exercise loadPlugins' load/skip decisions without a
 * real Postgres connection (mirrors the fakeDeleteDb pattern in repo.test.ts). */
function fakeDb(): Database {
  const builder = {
    insert: () => builder,
    values: () => builder,
    onConflictDoUpdate: () => builder,
    returning: async () => [{ enabled: true }],
  };
  return builder as unknown as Database;
}

const ACTION_STEP_SOURCE =
  'module.exports = { type: "test.step", schema: {}, execute: async () => ({ ok: true }) };';

describe('loadPlugins — manifest checksum enforcement', () => {
  let root: string;

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'discovery-checksum-test-'));
    // registerActionStep throws on duplicate names — each test uses distinct plugin names so
    // registrations from earlier tests in this file don't collide (the registry is module-level
    // singleton state, never reset between tests).
  });

  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  async function writePlugin(
    name: string,
    opts: { checksum: 'auto' | 'wrong' | 'none' | string; entrySource?: string },
  ) {
    const dir = join(root, name);
    await mkdir(dir, { recursive: true });
    const source = opts.entrySource ?? ACTION_STEP_SOURCE;
    await writeFile(join(dir, 'index.js'), source);

    let checksum: string | undefined;
    if (opts.checksum === 'auto') {
      checksum = sha256(source);
    } else if (opts.checksum === 'wrong') {
      checksum = 'f'.repeat(64);
    } else if (opts.checksum === 'none') {
      checksum = undefined;
    } else {
      checksum = opts.checksum;
    }

    const manifest: Record<string, unknown> = {
      name,
      type: 'action-step',
      version: '0.1.0',
      entry: 'index.js',
    };
    if (checksum !== undefined) manifest.checksum = checksum;
    await writeFile(join(dir, 'manifest.json'), JSON.stringify(manifest));
  }

  it('loads a plugin whose manifest checksum matches its entry file', async () => {
    await writePlugin('good-checksum-plugin', { checksum: 'auto' });

    await loadPlugins(fakeDb(), root);

    expect(actionStepRegistry.has('good-checksum-plugin')).toBe(true);
  });

  it('rejects a plugin with no checksum field declared, without crashing loadPlugins', async () => {
    await writePlugin('no-checksum-plugin', { checksum: 'none' });

    await expect(loadPlugins(fakeDb(), root)).resolves.toBeUndefined();
    expect(actionStepRegistry.has('no-checksum-plugin')).toBe(false);
  });

  it('rejects a plugin whose declared checksum does not match its entry contents', async () => {
    await writePlugin('mismatched-checksum-plugin', { checksum: 'wrong' });

    await expect(loadPlugins(fakeDb(), root)).resolves.toBeUndefined();
    expect(actionStepRegistry.has('mismatched-checksum-plugin')).toBe(false);
  });

  it('one bad plugin does not prevent other good plugins in the same batch from loading', async () => {
    await writePlugin('batch-bad-plugin', { checksum: 'wrong' });
    await writePlugin('batch-good-plugin-a', { checksum: 'auto' });
    await writePlugin('batch-good-plugin-b', { checksum: 'auto' });

    await loadPlugins(fakeDb(), root);

    expect(actionStepRegistry.has('batch-bad-plugin')).toBe(false);
    expect(actionStepRegistry.has('batch-good-plugin-a')).toBe(true);
    expect(actionStepRegistry.has('batch-good-plugin-b')).toBe(true);
  });
});
