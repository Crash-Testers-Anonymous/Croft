import { watch } from 'node:fs';
import { mkdir, readdir, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { type Database, overlays as overlaysTable } from '@streamtool/db';
import { createLogger } from '@streamtool/shared';
import { and, eq, notInArray, sql } from 'drizzle-orm';
import { USER_OVERLAYS_DIR } from './config.js';
import { isSafeOverlayName, type OverlayDef } from './registry.js';

const log = createLogger('overlays');

/** name -> dir/entry, kept in memory and refreshed on scan/watch events. This module owns every
 * write to the `overlays` table's type='user' rows — nothing else should touch them. */
const userOverlays = new Map<string, OverlayDef>();

export function listUserOverlays(): OverlayDef[] {
  return [...userOverlays.values()];
}

export function getUserOverlay(name: string): OverlayDef | undefined {
  return userOverlays.get(name);
}

/** A dir entry is a valid user overlay if it's `<name>.html` or `<name>/index.html`. */
async function resolveEntry(entryName: string): Promise<OverlayDef | null> {
  if (!isSafeOverlayName(entryName.replace(/\.html$/, ''))) return null;
  const full = join(USER_OVERLAYS_DIR, entryName);
  const info = await stat(full).catch(() => null);
  if (!info) return null;

  if (info.isFile() && entryName.endsWith('.html')) {
    return {
      name: entryName.slice(0, -'.html'.length),
      type: 'user',
      dir: USER_OVERLAYS_DIR,
      entry: full,
      hasAssets: false,
      eventTypes: '*',
    };
  }
  if (info.isDirectory()) {
    const indexPath = join(full, 'index.html');
    const indexInfo = await stat(indexPath).catch(() => null);
    if (indexInfo?.isFile()) {
      return {
        name: entryName,
        type: 'user',
        dir: full,
        entry: indexPath,
        hasAssets: true,
        eventTypes: '*',
      };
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

/** Single bulk upsert + a single delete for anything that vanished — no per-overlay round trip. */
async function syncOverlaysTable(db: Database): Promise<void> {
  const defs = [...userOverlays.values()];

  if (defs.length > 0) {
    await db
      .insert(overlaysTable)
      .values(defs.map((def) => ({ name: def.name, type: 'user', filePath: def.entry })))
      .onConflictDoUpdate({
        target: overlaysTable.name,
        set: { filePath: sql`excluded.file_path` },
      });
  }

  const stillPresent = defs.map((def) => def.name);
  await db.delete(overlaysTable).where(
    stillPresent.length > 0
      ? and(eq(overlaysTable.type, 'user'), notInArray(overlaysTable.name, stillPresent))
      : eq(overlaysTable.type, 'user'), // nothing left on disk — clear every user row
  );
}

/** Scans the mounted user/ volume on startup, then watches it for streamer-added/removed overlays. */
export async function startUserOverlayDiscovery(db: Database): Promise<void> {
  await scan(db);
  log.info(`discovered ${userOverlays.size} user overlay(s) in ${USER_OVERLAYS_DIR}`, {
    count: userOverlays.size,
    dir: USER_OVERLAYS_DIR,
  });

  let rescanTimer: NodeJS.Timeout | undefined;
  const rescan = (reason: string) => {
    scan(db)
      .then(() =>
        log.info(`user overlay rescan (${reason}): ${userOverlays.size} found`, {
          reason,
          count: userOverlays.size,
        }),
      )
      .catch((err) => log.error('user overlay rescan failed', { error: err }));
  };
  const scheduleRescan = () => {
    clearTimeout(rescanTimer);
    // debounce — a drag-and-drop of an HTML+CSS+JS folder fires several fs events at once
    rescanTimer = setTimeout(() => rescan('fs event'), 300);
  };

  const watcher = watch(USER_OVERLAYS_DIR, { recursive: true }, () => scheduleRescan());
  watcher.on('error', (err) => {
    // e.g. ENOSPC from hitting the host's inotify watch limit — fs.watch dies silently
    // otherwise, so fall back to a slow periodic poll instead of losing discovery entirely
    log.error('user overlay file watcher failed, falling back to polling', { error: err });
    setInterval(() => rescan('poll fallback'), 30_000);
  });
}
