import { watch } from 'node:fs';
import { mkdir, readdir, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { type Database, overlays as overlaysTable } from '@streamtool/db';
import { eq } from 'drizzle-orm';
import { USER_OVERLAYS_DIR } from './config.js';
import type { OverlayDef } from './registry.js';

/** name -> dir/file, kept in memory and refreshed on scan/watch events. */
const userOverlays = new Map<string, OverlayDef>();

export function listUserOverlays(): OverlayDef[] {
  return [...userOverlays.values()];
}

export function getUserOverlay(name: string): OverlayDef | undefined {
  return userOverlays.get(name);
}

/** A dir entry is a valid user overlay if it's `<name>.html` or `<name>/index.html`. */
async function resolveEntry(entryName: string): Promise<OverlayDef | null> {
  const full = join(USER_OVERLAYS_DIR, entryName);
  const info = await stat(full).catch(() => null);
  if (!info) return null;

  if (info.isFile() && entryName.endsWith('.html')) {
    return {
      name: entryName.slice(0, -'.html'.length),
      type: 'user',
      dir: USER_OVERLAYS_DIR,
      eventTypes: '*',
    };
  }
  if (info.isDirectory()) {
    const indexInfo = await stat(join(full, 'index.html')).catch(() => null);
    if (indexInfo?.isFile()) {
      return { name: entryName, type: 'user', dir: full, eventTypes: '*' };
    }
  }
  return null;
}

async function scan(db: Database): Promise<void> {
  await mkdir(USER_OVERLAYS_DIR, { recursive: true });
  const entries = await readdir(USER_OVERLAYS_DIR).catch(() => []);
  const seen = new Set<string>();

  for (const entryName of entries) {
    if (entryName.startsWith('.')) continue;
    const def = await resolveEntry(entryName);
    if (!def) continue;
    seen.add(def.name);
    userOverlays.set(def.name, def);
  }

  for (const name of userOverlays.keys()) {
    if (!seen.has(name)) userOverlays.delete(name);
  }

  await syncOverlaysTable(db);
}

async function syncOverlaysTable(db: Database): Promise<void> {
  for (const def of userOverlays.values()) {
    const existing = await db
      .select()
      .from(overlaysTable)
      .where(eq(overlaysTable.name, def.name))
      .limit(1);
    if (existing.length === 0) {
      await db.insert(overlaysTable).values({ name: def.name, type: 'user', filePath: def.dir });
    }
  }
}

/** Scans the mounted user/ volume on startup, then watches it for streamer-added/removed overlays. */
export async function startUserOverlayDiscovery(db: Database): Promise<void> {
  await scan(db);
  console.log(`[overlays] discovered ${userOverlays.size} user overlay(s) in ${USER_OVERLAYS_DIR}`);

  let rescanTimer: NodeJS.Timeout | undefined;
  const scheduleRescan = () => {
    clearTimeout(rescanTimer);
    // debounce — a drag-and-drop of an HTML+CSS+JS folder fires several fs events at once
    rescanTimer = setTimeout(() => {
      scan(db)
        .then(() => console.log(`[overlays] user overlay rescan: ${userOverlays.size} found`))
        .catch((err) => console.error('[overlays] user overlay rescan failed:', err));
    }, 300);
  };

  watch(USER_OVERLAYS_DIR, { recursive: true }, () => scheduleRescan());
}
