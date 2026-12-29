/**
 * The three small pages public-api serves itself: the viewer menu, the guest invite and the guest's
 * own page. One look, no build step, no third-party files. Everything that comes from people goes
 * through esc() here and textContent in the browser.
 */

import { randomBytes } from 'node:crypto';
import { DEFAULT_THEME, themeCss } from '@streamtool/shared/theme';
import type { Response } from 'express';
import { coreApi } from './coreClient.js';

export function esc(value: unknown): string {
  return String(value ?? '').replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c] ?? c,
  );
}

const STYLE = `

:root{--panel:color-mix(in srgb,var(--croft-dark) 88%,#fff);--text:#fff;--muted:#cbd5e1}
*{box-sizing:border-box}
body{margin:0;background:var(--croft-dark);color:var(--text);font:17px/1.5 system-ui,-apple-system,"Segoe UI",sans-serif}
main{max-width:980px;margin:0 auto;padding:24px 16px 64px}
h1{font-size:30px;line-height:1.2;margin:0 0 4px}
h2{font-size:20px;margin:0}
p{margin:8px 0}
a{color:var(--croft-accent)}
.muted{color:var(--muted)}
.bar{display:flex;flex-wrap:wrap;gap:12px;align-items:center;justify-content:space-between;margin-bottom:20px}
.note{border:2px solid var(--croft-primary);border-radius:12px;padding:12px 16px;margin:16px 0;background:var(--panel)}
.note.good{border-color:var(--croft-accent)}
#effects{display:grid;grid-template-columns:repeat(auto-fill,minmax(280px,1fr));gap:14px;padding:0;margin:0;list-style:none}
.effect,.panel{--tone:var(--croft-secondary);background:var(--panel);border:2px solid var(--tone);border-radius:14px;padding:16px;display:flex;flex-direction:column;gap:8px}
.effect.good{--tone:var(--croft-accent)}.effect.bad{--tone:var(--croft-primary)}
.effect h2{color:var(--tone)}
.effect p{margin:0}
.effect .foot{margin-top:auto;display:flex;flex-direction:column;gap:8px}
ul.prices{margin:0;padding:0;list-style:none;display:flex;flex-wrap:wrap;gap:6px}
ul.prices li{background:color-mix(in srgb,var(--croft-dark) 76%,#fff);border-radius:999px;padding:2px 10px;font-size:15px}
select,button,.button{font:inherit;min-height:44px;border-radius:10px;padding:8px 16px}
select{width:100%;background:var(--croft-dark);color:var(--text);border:2px solid var(--croft-secondary)}
button,.button{display:inline-block;border:0;background:var(--croft-primary);color:var(--croft-dark);font-weight:800;cursor:pointer;text-decoration:none;text-align:center}
button.quiet{background:transparent;border:2px solid var(--croft-secondary);color:var(--text)}
button:disabled{background:color-mix(in srgb,var(--croft-dark) 70%,#fff);color:var(--muted);cursor:default}
:focus-visible{outline:3px solid var(--croft-accent);outline-offset:2px}
.panel{max-width:620px;margin:0 auto}
`;

/** The host's colours. Asked for with every page, used from the next one on: a page never waits. */
let colours = themeCss(DEFAULT_THEME);
function refreshColours(): void {
  coreApi.getTheme().then(
    (theme) => {
      colours = themeCss(theme);
    },
    () => {}, // core is away: keep the ones we have
  );
}

/** Sends a page. Scripts only run with this response's nonce; other sites cannot frame it unless the
 * service allows Twitch to (the existing frame-ancestors rule stays in place). */
export function sendPage(
  res: Response,
  page: { title: string; body: string; script?: string; status?: number; formTo?: string },
): void {
  refreshColours();
  const nonce = randomBytes(16).toString('base64');
  const frames = String(res.getHeader('content-security-policy') ?? "frame-ancestors 'none'");
  res.setHeader(
    'content-security-policy',
    `default-src 'none'; style-src 'nonce-${nonce}'; script-src 'nonce-${nonce}'; connect-src 'self'; form-action 'self'; base-uri 'none'; ${frames}`,
  );
  res.setHeader('referrer-policy', 'no-referrer');
  res.setHeader('cache-control', 'no-store');
  res
    .status(page.status ?? 200)
    .type('html')
    .send(
      `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>${esc(page.title)}</title><style nonce="${nonce}">${colours}${STYLE}</style></head><body><main>${page.body}</main>${page.script ? `<script nonce="${nonce}">${page.script}</script>` : ''}</body></html>`,
    );
}

export const MENU_BODY = `
<div class="bar"><div><h1 id="title">Game effects</h1><p class="muted" id="sub">Loading...</p></div><div id="who"></div></div>
<div id="status" class="note" role="status" hidden></div>
<ul id="effects"></ul>`;

/** Runs in the viewer's browser. Plain text, so it can be sent with the page's nonce. */
export const MENU_SCRIPT = `
const $ = (id) => document.getElementById(id);
const node = (tag, cls, text) => { const n = document.createElement(tag); if (cls) n.className = cls; if (text !== undefined) n.textContent = text; return n; };
let me = null, balance = null, menu = null, busy = false;
const chosen = {};
async function get(path) { const r = await fetch(path, { credentials: 'same-origin' }); return r.ok ? r.json() : null; }
function say(text, good) { const s = $('status'); s.hidden = !text; s.textContent = text || ''; s.className = good ? 'note good' : 'note'; }
function prices(e) {
  const list = node('ul', 'prices'); const add = (t) => list.append(node('li', '', t));
  if (e.points !== null) add(e.points === 0 ? 'free' : e.points + ' ' + menu.currency);
  if (e.bits) add(e.bits + ' bits'); if (e.tip) add('tip of ' + e.tip);
  if (e.reward) add('reward "' + e.reward + '"'); if (e.gift) add('TikTok gift ' + e.gift);
  if (e.onSub) add('new sub'); if (e.onGiftSubs) add(e.onGiftSubs + ' gift subs');
  return list;
}
function facts(e) {
  const f = [];
  if (e.seconds) f.push('lasts ' + e.seconds + ' s'); if (e.cooldown) f.push('once every ' + e.cooldown + ' s');
  if (e.limit) f.push(e.limit + 'x per viewer'); if (e.level !== 'everyone') f.push('for ' + e.level + 's and up');
  return f.join(' \\u00b7 ');
}
function card(e) {
  const li = node('li', 'effect ' + (e.kind === 'good' || e.kind === 'bad' ? e.kind : ''));
  li.append(node('h2', '', e.name), node('p', '', e.description), prices(e));
  if (facts(e)) li.append(node('p', 'muted', facts(e)));
  const foot = node('div', 'foot');
  if (e.points !== null) {
    if (e.choices.length) {
      const pick = node('select'); pick.setAttribute('aria-label', 'Pick one for ' + e.name);
      for (const c of e.choices) { const o = node('option', '', c.replaceAll('_', ' ')); o.value = c; pick.append(o); }
      if (chosen[e.id]) pick.value = chosen[e.id];
      pick.onchange = () => { chosen[e.id] = pick.value; };
      foot.append(pick);
    }
    const b = node('button', '', e.readyIn > 0 ? 'Ready in ' + e.readyIn + ' s' : 'Get it');
    b.disabled = busy || !me || !menu.open || e.readyIn > 0 || (balance !== null && balance < e.points);
    b.onclick = () => ask(e);
    foot.append(b);
    if (me && balance !== null && balance < e.points) foot.append(node('p', 'muted', 'You need ' + (e.points - balance) + ' more ' + menu.currency + '.'));
  }
  li.append(foot); return li;
}
function draw() {
  $('title').textContent = menu.game ? 'Effects for ' + menu.game : 'Game effects';
  $('sub').textContent = !menu.enabled ? 'Game effects are off right now.' : menu.paused ? 'Paused by the streamer.' : !menu.open ? 'Opens when the stream is live.' : 'Pay here, or type !effect and a name in chat.';
  $('who').replaceChildren(...(me ? [node('p', '', me.displayName + (balance === null ? '' : ' \\u00b7 ' + balance + ' ' + menu.currency))] : [Object.assign(node('a', 'button', 'Sign in with Twitch'), { href: '/auth/twitch/login?redirect=/effects/menu' })]));
  if (!$('effects').contains(document.activeElement) || document.activeElement.tagName !== 'SELECT') $('effects').replaceChildren(...menu.effects.map(card));
}
async function load() {
  const [m, who] = await Promise.all([get('/effects'), get('/me')]);
  if (!m) { $('sub').textContent = 'The menu cannot be loaded right now.'; return; }
  menu = m; me = who; const p = me ? await get('/me/points') : null; balance = p ? p.balance : null; draw();
}
async function ask(e) {
  busy = true; draw();
  try {
    const r = await fetch('/effects/' + e.id + '/request', { method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ requestKey: crypto.randomUUID(), choice: e.choices.length ? (chosen[e.id] || e.choices[0]) : undefined }) });
    const a = await r.json(); say(a.ok ? a.message : a.error, a.ok);
  } catch { say('That did not work. Your points are only taken when the effect was accepted.', false); }
  busy = false; await load();
}
load(); setInterval(() => { if (!document.hidden && !busy) load(); }, 10000);
`;
