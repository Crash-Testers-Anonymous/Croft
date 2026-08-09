import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { loadIntegrationPlugins } from './plugins.js';

function sha256(contents: string): string {
  return createHash('sha256').update(contents).digest('hex');
}

function integrationSource(name: string): string {
  return `module.exports = { name: ${JSON.stringify(name)}, create: () => ({ name: ${JSON.stringify(name)}, async enable() {}, async disable() {}, isConnected: () => true }) };`;
}

let pluginsDir: string;

async function writePlugin(
  name: string,
  opts: { type?: string; source?: string; checksum?: string | null } = {},
): Promise<void> {
  const dir = join(pluginsDir, name);
  await mkdir(dir, { recursive: true });
  const source = opts.source ?? integrationSource(name);
  await writeFile(join(dir, 'index.js'), source);
  const manifest: Record<string, unknown> = {
    name,
    type: opts.type ?? 'integration',
    version: '1.0.0',
    entry: 'index.js',
  };
  if (opts.checksum !== null) {
    manifest.checksum = opts.checksum ?? sha256(source);
  }
  await writeFile(join(dir, 'manifest.json'), JSON.stringify(manifest));
}

beforeEach(async () => {
  pluginsDir = await mkdtemp(join(tmpdir(), 'streamtool-integration-plugins-'));
});

afterEach(async () => {
  await rm(pluginsDir, { recursive: true, force: true });
});

describe('loadIntegrationPlugins', () => {
  it('returns an empty array when the plugins dir does not exist', async () => {
    expect(await loadIntegrationPlugins(join(pluginsDir, 'nonexistent'))).toEqual([]);
  });

  it('loads a well-formed integration plugin with a correct checksum', async () => {
    await writePlugin('custom-thing');
    const modules = await loadIntegrationPlugins(pluginsDir);
    expect(modules).toHaveLength(1);
    expect(modules[0].name).toBe('custom-thing');
    expect(typeof modules[0].create).toBe('function');
  });

  it('skips manifests of any other plugin type (action-step, platform, feature)', async () => {
    await writePlugin('a-step', { type: 'action-step' });
    await writePlugin('a-platform', { type: 'platform' });
    await writePlugin('a-feature', { type: 'feature' });
    expect(await loadIntegrationPlugins(pluginsDir)).toEqual([]);
  });

  it('refuses to load a plugin with no checksum field', async () => {
    await writePlugin('no-checksum', { checksum: null });
    expect(await loadIntegrationPlugins(pluginsDir)).toEqual([]);
  });

  it('refuses to load a plugin whose checksum does not match its entry file', async () => {
    await writePlugin('bad-checksum', { checksum: sha256('not the real source') });
    expect(await loadIntegrationPlugins(pluginsDir)).toEqual([]);
  });

  it('skips an entry that does not export a valid IntegrationModule shape', async () => {
    await writePlugin('malformed', { source: 'module.exports = { oops: true };' });
    expect(await loadIntegrationPlugins(pluginsDir)).toEqual([]);
  });

  it('loads the valid plugins and skips the invalid ones in the same directory', async () => {
    await writePlugin('good-one');
    await writePlugin('bad-checksum', { checksum: sha256('wrong') });
    await writePlugin('a-step', { type: 'action-step' });
    const modules = await loadIntegrationPlugins(pluginsDir);
    expect(modules.map((m) => m.name)).toEqual(['good-one']);
  });
});
