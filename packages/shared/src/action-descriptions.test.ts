import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { ACTION_DESCRIPTIONS } from './action-descriptions.js';
import { STARTER_COMMANDS } from './starter-commands.js';

describe('ACTION_DESCRIPTIONS', () => {
  it('has one for every starter command', () => {
    const names = Object.values(STARTER_COMMANDS).map((c) => `!${c.command}`);
    expect(names.filter((name) => !ACTION_DESCRIPTIONS[name])).toEqual([]);
  });

  it('is what the migration gives existing installs', () => {
    const file = new URL('../../db/drizzle/0051_action_descriptions.sql', import.meta.url);
    const rows = readFileSync(file, 'utf8').matchAll(
      /^ {2}\('((?:[^']|'')*)', '((?:[^']|'')*)'\)/gm,
    );
    const text = (sql: string) => sql.replaceAll("''", "'");
    expect(Object.fromEntries([...rows].map((r) => [text(r[1]), text(r[2])]))).toEqual(
      ACTION_DESCRIPTIONS,
    );
  });
});
