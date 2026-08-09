import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { loadUserIntegrations } from './user-integrations.js';

function sha256(contents: string): string {
  return createHash('sha256').update(contents).digest('hex');
}

function integrationSource(name: string): string {
  return `module.exports = { name: ${JSON.stringify(name)}, create: () => ({ name: ${JSON.stringify(name)}, async enable() {}, async disable() {}, isConnected: () => true }) };`;
}

let userIntegrationsDir: string;

async function writeUserIntegration(
  name: string,
  opts: { type?: string; source?: string; checksum?: string | null } = {},
): Promise<void> {
  const dir = join(userIntegrationsDir, name);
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
  userIntegrationsDir = await mkdtemp(join(tmpdir(), 'streamtool-user-integrations-'));
});

afterEach(async () => {
  await rm(userIntegrationsDir, { recursive: true, force: true });
});

describe('loadUserIntegrations', () => {
  it('returns an empty array when the directory does not exist', async () => {
    expect(await loadUserIntegrations(join(userIntegrationsDir, 'nonexistent'))).toEqual([]);
  });

  it('loads a well-formed user integration with a correct checksum', async () => {
    await writeUserIntegration('custom-thing');
    const modules = await loadUserIntegrations(userIntegrationsDir);
    expect(modules).toHaveLength(1);
    expect(modules[0].name).toBe('custom-thing');
    expect(typeof modules[0].create).toBe('function');
  });

  it('skips manifests of any other plugin type (action-step, platform, feature)', async () => {
    await writeUserIntegration('a-step', { type: 'action-step' });
    await writeUserIntegration('a-platform', { type: 'platform' });
    await writeUserIntegration('a-feature', { type: 'feature' });
    expect(await loadUserIntegrations(userIntegrationsDir)).toEqual([]);
  });

  it('refuses to load an entry with no checksum field', async () => {
    await writeUserIntegration('no-checksum', { checksum: null });
    expect(await loadUserIntegrations(userIntegrationsDir)).toEqual([]);
  });

  it('refuses to load an entry whose checksum does not match its file', async () => {
    await writeUserIntegration('bad-checksum', { checksum: sha256('not the real source') });
    expect(await loadUserIntegrations(userIntegrationsDir)).toEqual([]);
  });

  it('skips an entry that does not export a valid IntegrationModule shape', async () => {
    await writeUserIntegration('malformed', { source: 'module.exports = { oops: true };' });
    expect(await loadUserIntegrations(userIntegrationsDir)).toEqual([]);
  });

  it('loads the valid entries and skips the invalid ones in the same directory', async () => {
    await writeUserIntegration('good-one');
    await writeUserIntegration('bad-checksum', { checksum: sha256('wrong') });
    await writeUserIntegration('a-step', { type: 'action-step' });
    const modules = await loadUserIntegrations(userIntegrationsDir);
    expect(modules.map((m) => m.name)).toEqual(['good-one']);
  });
});
