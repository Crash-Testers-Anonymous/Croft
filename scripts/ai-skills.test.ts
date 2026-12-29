import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const DOCS = 'https://raw.githubusercontent.com/Crash-Testers-Anonymous/Croft/main/';
const names = readdirSync('ai-skills/skills');
const api = JSON.parse(readFileSync('docs/develop/openapi.json', 'utf8')).paths;

describe.each(names)('skill %s', (name) => {
  const text = readFileSync(`ai-skills/skills/${name}/SKILL.md`, 'utf8');

  it('says its own name and when to use it', () => {
    expect(text).toMatch(
      new RegExp(`^---\nname: ${name}\ndescription: Use when .{40,1000}\n---\n`),
    );
  });

  it('links to pages that exist', () => {
    const links = text.match(/https:\/\/raw\.githubusercontent\.com\/[^\s),]+/g) ?? [];
    expect(links.length).toBeGreaterThan(0);
    const missing = links.filter((link) => !existsSync(link.replace(DOCS, '').replace(/\.$/, '')));
    expect(missing).toEqual([]);
  });

  it('names routes that exist', () => {
    const routes = [...text.matchAll(/`(GET|POST|PUT|DELETE) (\/[^`\s]+)`/g)];
    const missing = routes.filter(
      ([, method, path]) => !api[`/core${path}`]?.[method.toLowerCase()],
    );
    expect(missing.map(([all]) => all)).toEqual([]);
  });
});

it('are listed in the docs', () => {
  const page = readFileSync('docs/features/ai-skills.md', 'utf8');
  expect(names.filter((name) => !page.includes(`\`${name}\``))).toEqual([]);
});
