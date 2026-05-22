/**
 * Generic plugin loader (Phase 13). Every plugin type — platform connector,
 * integration, action step, feature — registers into one of these and can
 * additionally be discovered from disk via discoverPlugins(), so a
 * third-party plugin dropped into the mounted plugins/ volume works exactly
 * like a first-party one. Built-in steps register programmatically today
 * (see packages/core/src/plugins) — discoverPlugins() is the same path a
 * future on-disk plugin uses, wired end-to-end now even though the volume
 * is empty until someone drops something in it.
 */
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import type { PluginManifest } from './plugin.js';

export class PluginRegistry<T> {
  private readonly entries = new Map<string, { manifest: PluginManifest; instance: T }>();

  register(manifest: PluginManifest, instance: T): void {
    if (this.entries.has(manifest.name)) {
      throw new Error(`Plugin "${manifest.name}" is already registered.`);
    }
    this.entries.set(manifest.name, { manifest, instance });
  }

  get(name: string): T | undefined {
    return this.entries.get(name)?.instance;
  }

  getManifest(name: string): PluginManifest | undefined {
    return this.entries.get(name)?.manifest;
  }

  has(name: string): boolean {
    return this.entries.has(name);
  }

  list(): Array<{ manifest: PluginManifest; instance: T }> {
    return [...this.entries.values()];
  }
}

export interface DiscoveredPlugin {
  manifest: PluginManifest;
  /** Absolute path to the entry module — import with `await import(pathToFileURL(entryPath).href)`. */
  entryPath: string;
  dir: string;
}

/**
 * Scans a directory of plugin subdirectories, each expected to contain a
 * manifest.json matching PluginManifest. Missing directories are treated as
 * "no plugins here yet", not an error — the third-party plugins/ volume is
 * empty by default.
 */
export async function discoverPlugins(rootDir: string): Promise<DiscoveredPlugin[]> {
  let entries: string[];
  try {
    entries = await readdir(rootDir);
  } catch {
    return [];
  }

  const found: DiscoveredPlugin[] = [];
  for (const entry of entries) {
    const dir = path.join(rootDir, entry);
    const manifestPath = path.join(dir, 'manifest.json');
    try {
      const raw = await readFile(manifestPath, 'utf8');
      const manifest = JSON.parse(raw) as PluginManifest;
      validateManifest(manifest, manifestPath);
      found.push({ manifest, entryPath: resolveEntryPath(dir, manifest.entry), dir });
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') continue; // not a plugin dir
      console.warn(`[plugin-loader] skipping ${dir}: ${(err as Error).message}`);
    }
  }
  return found;
}

/** Resolves manifest.entry under the plugin's own dir and refuses to leave it — a manifest is untrusted input. */
function resolveEntryPath(dir: string, entry: string): string {
  const root = path.resolve(dir) + path.sep;
  const resolved = path.resolve(dir, entry);
  if (!resolved.startsWith(root)) {
    throw new Error(`plugin entry "${entry}" escapes its plugin directory "${dir}"`);
  }
  return resolved;
}

function validateManifest(manifest: PluginManifest, source: string): void {
  const required: (keyof PluginManifest)[] = ['name', 'type', 'version', 'entry'];
  for (const field of required) {
    if (!manifest[field]) {
      throw new Error(`${source} is missing required field "${field}"`);
    }
  }
  const validTypes = ['platform', 'integration', 'action-step', 'feature'];
  if (!validTypes.includes(manifest.type)) {
    throw new Error(
      `${source} has invalid type "${manifest.type}" — expected one of ${validTypes.join(', ')}`,
    );
  }
}

/** Dynamically imports a discovered plugin's entry module. */
export async function importPluginEntry<T = unknown>(entryPath: string): Promise<T> {
  const mod = await import(pathToFileURL(entryPath).href);
  return (mod.default ?? mod) as T;
}
