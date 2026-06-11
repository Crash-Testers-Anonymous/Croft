import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  ChecksumMismatchError,
  discoverPlugins,
  PluginRegistry,
  verifyEntryChecksum,
} from './plugin-loader.js';

function sha256(contents: string): string {
  return createHash('sha256').update(contents).digest('hex');
}

describe('discoverPlugins', () => {
  let root: string;

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'plugin-loader-test-'));
  });

  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  async function writeManifest(pluginDir: string, entry: string) {
    await mkdir(pluginDir, { recursive: true });
    await writeFile(
      join(pluginDir, 'manifest.json'),
      JSON.stringify({ name: 'x', type: 'action-step', version: '0.1.0', entry }),
    );
  }

  it('returns a well-formed plugin with its entry resolved under its own directory', async () => {
    const pluginDir = join(root, 'good-plugin');
    await writeManifest(pluginDir, 'index.js');

    const found = await discoverPlugins(root);
    expect(found).toHaveLength(1);
    expect(found[0].entryPath).toBe(resolve(pluginDir, 'index.js'));
  });

  it('refuses a manifest whose entry path escapes its own plugin directory', async () => {
    const pluginDir = join(root, 'evil-plugin');
    // Would resolve outside `root` entirely — the classic path-traversal payload.
    await writeManifest(pluginDir, '../../../../../../etc/passwd');

    const found = await discoverPlugins(root);
    expect(found).toHaveLength(0); // skipped, not thrown out of discoverPlugins
  });

  it('a malicious sibling does not prevent a well-formed plugin from loading', async () => {
    await writeManifest(join(root, 'evil-plugin'), '../outside.js');
    await writeManifest(join(root, 'good-plugin'), 'index.js');

    const found = await discoverPlugins(root);
    expect(found).toHaveLength(1);
    expect(found[0].manifest.name).toBe('x');
  });

  it('returns an empty list for a missing directory instead of throwing', async () => {
    await expect(discoverPlugins(join(root, 'does-not-exist'))).resolves.toEqual([]);
  });
});

describe('verifyEntryChecksum', () => {
  let root: string;

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'plugin-checksum-test-'));
  });

  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  async function makePlugin(entryContents: string, checksum?: string) {
    const dir = join(root, 'plugin');
    await mkdir(dir, { recursive: true });
    const entryPath = join(dir, 'index.js');
    await writeFile(entryPath, entryContents);
    const manifest = {
      name: 'test-plugin',
      type: 'action-step' as const,
      version: '0.1.0',
      entry: 'index.js',
      ...(checksum !== undefined ? { checksum } : {}),
    };
    return { manifest, entryPath, dir };
  }

  it('resolves without error when the checksum matches the entry file contents', async () => {
    const contents =
      'module.exports = { type: "noop", schema: {}, execute: async () => ({ ok: true }) };';
    const discovered = await makePlugin(contents, sha256(contents));

    await expect(verifyEntryChecksum(discovered)).resolves.toBeUndefined();
  });

  it('throws ChecksumMismatchError when the manifest has no checksum field', async () => {
    const discovered = await makePlugin('module.exports = {};');

    await expect(verifyEntryChecksum(discovered)).rejects.toThrow(ChecksumMismatchError);
    await expect(verifyEntryChecksum(discovered)).rejects.toThrow(/no "checksum" field/);
  });

  it('throws ChecksumMismatchError when the checksum does not match the entry contents', async () => {
    const discovered = await makePlugin('module.exports = {};', 'deadbeef'.repeat(8));

    await expect(verifyEntryChecksum(discovered)).rejects.toThrow(ChecksumMismatchError);
    await expect(verifyEntryChecksum(discovered)).rejects.toThrow(/checksum mismatch/);
  });

  it('detects tampering: a checksum valid at write time is rejected after the file changes', async () => {
    const original = 'module.exports = { safe: true };';
    const discovered = await makePlugin(original, sha256(original));
    await expect(verifyEntryChecksum(discovered)).resolves.toBeUndefined();

    // Tamper with the entry after the checksum was computed, without updating the manifest.
    await writeFile(discovered.entryPath, 'module.exports = { safe: false, malicious: true };');

    await expect(verifyEntryChecksum(discovered)).rejects.toThrow(ChecksumMismatchError);
  });
});

describe('PluginRegistry', () => {
  it('registers and looks up by name, and rejects duplicate registration', () => {
    const registry = new PluginRegistry<{ run(): number }>();
    const manifest = { name: 'foo', type: 'action-step' as const, version: '0.1.0', entry: 'x' };
    registry.register(manifest, { run: () => 42 });

    expect(registry.has('foo')).toBe(true);
    expect(registry.get('foo')?.run()).toBe(42);
    expect(registry.getManifest('foo')).toEqual(manifest);
    expect(() => registry.register(manifest, { run: () => 0 })).toThrow(/already registered/);
  });
});
