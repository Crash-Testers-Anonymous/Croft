#!/usr/bin/env node
/**
 * Operator helper: prints the SHA-256 hex digest a plugin's manifest.json "checksum" field must
 * contain in order for discoverPlugins()/loadPlugins() to accept its entry file. See
 * docs/develop/plugin-files.md for why this exists.
 *
 * Usage:
 *   npx tsx packages/core/scripts/checksum-plugin.ts <path/to/entry.js>
 *
 * Equivalent one-liner if you don't want to run this script:
 *   node -e "console.log(require('crypto').createHash('sha256').update(require('fs').readFileSync(process.argv[1])).digest('hex'))" <path/to/entry.js>
 * or on most Unix systems: sha256sum <path/to/entry.js>
 */
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';

async function main() {
  const entryPath = process.argv[2];
  if (!entryPath) {
    console.error('Usage: checksum-plugin.ts <path/to/entry.js>');
    process.exit(1);
  }

  const contents = await readFile(entryPath);
  const digest = createHash('sha256').update(contents).digest('hex');
  console.log(digest);
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
