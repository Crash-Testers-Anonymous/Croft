import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const dir = new URL('../../../db/drizzle/', import.meta.url);
const sql = readdirSync(dir)
  .filter((f) => f.endsWith('.sql'))
  .map((f) => readFileSync(new URL(f, dir), 'utf8'))
  .join('\n');

describe('Twitch tool starter commands', () => {
  it.each(['!pick', '!panic', '!checkvip'])('%s arrives switched off', (name) => {
    expect(sql).toContain(`INSERT INTO actions (name, enabled) VALUES ('${name}', false)`);
    expect(sql).not.toContain(`VALUES ('${name}', true)`);
  });
});
