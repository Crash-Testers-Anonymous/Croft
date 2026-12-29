import { createHash } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { join, posix } from 'node:path';
import { defineConfig } from 'vitepress';

const REPO = 'https://github.com/Crash-Testers-Anonymous/Croft/blob/main';

/** Title and page, in reading order. scripts/docs.test.ts checks that every page is in here. */
export const sidebar = [
  {
    text: 'Install',
    items: [
      ['Setup guide', 'install/setup-guide'],
      ['Docker Compose', 'install/docker-compose'],
      ['Kubernetes', 'install/kubernetes'],
      ['Environment variables', 'install/environment-variables'],
      ['Helm values', 'install/helm-values'],
      ['Questions and problems', 'faq'],
    ],
  },
  {
    text: 'Connect platforms',
    items: [
      ['Twitch', 'connect/twitch'],
      ['YouTube', 'connect/youtube'],
      ['Kick', 'connect/kick'],
      ['TikTok', 'connect/tiktok'],
      ['Integrations', 'features/integrations'],
    ],
  },
  {
    text: 'Features',
    items: [
      ['Actions and triggers', 'features/actions-and-triggers'],
      ['Action steps', 'features/action-steps'],
      ['Chat commands', 'features/chat-commands'],
      ['Overlays', 'features/overlays'],
      ['Your own look', 'features/theme'],
      ['Voice triggers', 'features/voice-triggers'],
      ['AI access', 'features/ai-access'],
      ['AI skills', 'features/ai-skills'],
      ['Rewards and loyalty', 'features/rewards-and-loyalty'],
      ['Game queue', 'features/game-queue'],
      ['Game effects', 'features/game-effects'],
      ['Auto-moderation', 'features/auto-moderation'],
      ['TTS and sound effects', 'features/tts-and-sfx'],
      ['AI personas', 'features/ai-personas'],
    ],
  },
  {
    text: 'Run it',
    items: [
      ['Runbooks', 'operate/runbooks'],
      ['Observability', 'operate/observability'],
      ['Redis: high availability', 'operate/redis-high-availability'],
    ],
  },
  {
    text: 'API and development',
    items: [
      ['API explorer', 'develop/api'],
      ['REST API', 'develop/rest-api'],
      ['WebSocket API', 'develop/websocket-api'],
      ['Game mod protocol', 'develop/game-mod-protocol'],
      ['Architecture', 'develop/architecture'],
      ['Plugins and SDK', 'develop/plugins-and-sdk'],
      ['Plugin files', 'develop/plugin-files'],
      ['Overlay settings', 'develop/overlay-settings'],
      ['Tests in CI', 'develop/ci-tests'],
      ['Redis Streams', 'develop/redis-streams'],
    ],
  },
  {
    text: 'Examples',
    items: [
      ['Integration', 'develop/examples/custom-integration'],
      ['Plugin', 'develop/examples/custom-plugin'],
      ['Dashboard', 'develop/examples/custom-dashboard'],
      ['WebSocket app', 'develop/examples/websocket-app'],
      ['Viewer website', 'develop/examples/viewer-website'],
    ],
  },
] as { text: string; items: [string, string][] }[];

const base = process.env.DOCS_BASE ?? '/';
/** File name and content of every inline script, see transformHtml. */
const scripts = new Map<string, string>();

export default defineConfig({
  title: 'Croft',
  description: 'Self-hosted stream bot and overlays',
  lang: 'en',
  base,
  // The files stay plain Markdown that GitHub shows as well: a folder's page is README.md there.
  rewrites: { 'README.md': 'index.md' },
  markdown: {
    config(md) {
      // On GitHub a page can link to any file of the repository. The website has only the pages, so
      // there a link to something else goes to GitHub.
      md.core.ruler.push('repo-links', (state) => {
        for (const block of state.tokens) {
          for (const token of block.children ?? []) {
            const href = token.type === 'link_open' ? (token.attrGet('href') ?? '') : '';
            if (!href || /^([a-z]+:|#|\/)/.test(href)) continue;
            const file = posix.join('docs', posix.dirname(state.env.relativePath), href);
            const isPage = file.startsWith('docs/') && /\.md(#|$)/.test(file);
            if (!isPage) token.attrSet('href', `${REPO}/${file}`);
          }
        }
      });
    },
  },
  // The dashboard serves the site under a policy without inline scripts, so each becomes a file.
  transformHtml: (html) =>
    html.replace(/<script( id="[^"]*")?>([\s\S]+?)<\/script>/g, (_all, id = '', code) => {
      const file = `inline.${createHash('sha256').update(code).digest('hex').slice(0, 12)}.js`;
      scripts.set(file, code);
      return `<script${id} src="${base}assets/${file}"></script>`;
    }),
  buildEnd({ outDir }) {
    for (const [file, code] of scripts) writeFileSync(join(outDir, 'assets', file), code);
  },
  themeConfig: {
    sidebar: sidebar.map(({ text, items }) => ({
      text,
      collapsed: false,
      items: items.map(([title, link]) => ({ text: title, link: `/${link}` })),
    })),
    outline: [2, 3],
    search: { provider: 'local' },
  },
});
