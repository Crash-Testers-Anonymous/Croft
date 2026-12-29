/** The docs read well on GitHub and on the website: no page is lost and no link is dead. */
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join, posix } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';
import { sidebar } from '../docs/.vitepress/config';

const DOCS = fileURLToPath(new URL('../docs/', import.meta.url));
const pages = readdirSync(DOCS, { recursive: true, encoding: 'utf8' })
  .filter((f) => f.endsWith('.md') && !f.startsWith('.vitepress'))
  .map((f) => f.replaceAll('\\', '/'));
const read = (page: string) => readFileSync(join(DOCS, page), 'utf8');

/** The anchor GitHub gives a heading. */
const anchor = (heading: string) =>
  heading
    .replace(/\[([^\]]*)\]\([^)]*\)|`|\*\*/g, '$1')
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\-_ ]/gu, '')
    .replaceAll(' ', '-');
const anchors = (page: string) =>
  new Set([...read(page).matchAll(/^#{1,6} (.+)$/gm)].map(([, h]) => anchor(h)));

it('every page is in the menu, once', () => {
  const menu = sidebar.flatMap((group) => group.items.map(([, link]) => `${link}.md`));
  expect(menu.sort()).toEqual(pages.filter((p) => p !== 'README.md').sort());
});

it('every link goes to a file and a heading that exist', () => {
  const dead: string[] = [];
  for (const page of pages) {
    const text = read(page).replace(/```[\s\S]*?```/g, '');
    for (const [, link] of text.matchAll(/\]\(([^)\s]+)\)/g)) {
      if (/^[a-z]+:/.test(link)) continue;
      const [file, heading] = link.split('#');
      const target = file ? posix.join(dirname(page), file) : page;
      if (!existsSync(join(DOCS, target))) dead.push(`${page} -> ${link}`);
      else if (heading && pages.includes(target) && !anchors(target).has(heading)) {
        dead.push(`${page} -> ${link}`);
      }
    }
  }
  expect(dead).toEqual([]);
});
