/**
 * Game effects for people outside: the menu with prices, asking for an effect, and the pages for
 * guest streamers. Like the rest of this service it only talks to core.
 */
import { randomBytes } from 'node:crypto';
import { asyncHandler } from '@streamtool/shared';
import type { Express, Request, Response } from 'express';
import { CoreApiError, coreApi } from './coreClient.js';
import { requireViewer } from './identity.js';
import { esc, MENU_BODY, MENU_SCRIPT, sendPage } from './pages.js';

const TOKEN_RE = /^[A-Za-z0-9_-]{43}$/;
const INVITE_COOKIE = 'streamtool_guest_invite';

function problem(res: Response, text: string, status = 400): void {
  sendPage(res, {
    title: 'Playing together',
    status,
    body: `<div class="panel"><h1>That did not work</h1><p>${esc(text)}</p><p class="muted">Ask the streamer who invited you for a new link.</p></div>`,
  });
}

/** core's own words for a 4xx, or null when something else is wrong. */
function coreMessage(err: unknown): string | null {
  if (!(err instanceof CoreApiError) || err.status >= 500) return null;
  const { error } = (err.body ?? {}) as { error?: unknown };
  return typeof error === 'string' ? error : 'This link does not work.';
}

/** Runs a page handler; what core refuses becomes a readable page instead of a 502. */
const page = (handler: (req: Request, res: Response) => Promise<void>) =>
  asyncHandler(async (req, res) => {
    try {
      await handler(req, res);
    } catch (err) {
      const message = coreMessage(err);
      if (!message) throw err;
      problem(res, message);
    }
  });

const SHARED_LIST = `<ul><li>new subs and gift subs on your channel</li><li>channel point redemptions on your channel</li><li>your public chat, including bits (that is public anyway)</li></ul>`;

export function registerGameEffectRoutes(app: Express): void {
  app.get(
    '/effects',
    asyncHandler(async (_req, res) => {
      res.json(await coreApi.getEffects());
    }),
  );

  app.get('/effects/menu', (_req, res) => {
    sendPage(res, { title: 'Game effects', body: MENU_BODY, script: MENU_SCRIPT });
  });

  app.post(
    '/effects/:effectId/request',
    requireViewer,
    asyncHandler(async (req, res) => {
      const viewer = req.viewer!;
      const effectId = Number(req.params.effectId);
      const { requestKey, choice } = req.body ?? {};
      const goodKey = typeof requestKey === 'string' && /^[A-Za-z0-9-]{8,64}$/.test(requestKey);
      const goodChoice =
        choice === undefined || (typeof choice === 'string' && choice.length <= 64);
      if (!Number.isInteger(effectId) || !goodKey || !goodChoice) {
        res.status(400).json({ ok: false, error: 'Invalid request.' });
        return;
      }
      const result = await coreApi.askEffect({
        platform: viewer.platform,
        userId: viewer.userId,
        username: viewer.username,
        displayName: viewer.displayName,
        effectId,
        choice,
        requestKey,
      });
      res.status(result.ok ? 200 : 400).json(result);
    }),
  );

  // --- Guest streamers ---

  // Twitch sends the guest back here. Registered before /guest/:token.
  app.get(
    '/guest/callback',
    page(async (req, res) => {
      const [state, token] = String(req.cookies?.[INVITE_COOKIE] ?? '').split('.');
      res.clearCookie(INVITE_COOKIE, { path: '/guest' });
      if (req.query.error) return problem(res, 'You did not give permission. Nothing is shared.');
      const { code } = req.query;
      if (
        !state ||
        req.query.state !== state ||
        !TOKEN_RE.test(token ?? '') ||
        typeof code !== 'string'
      ) {
        return problem(res, 'The sign-in took too long or was started in another browser.');
      }
      const { manageToken } = await coreApi.acceptInvite(token, code);
      res.redirect(303, `/guest/manage/${manageToken}`);
    }),
  );

  app.get(
    '/guest/manage/:token',
    page(async (req, res) => {
      const { token } = req.params;
      if (!TOKEN_RE.test(token)) return problem(res, 'This link does not work.', 404);
      const guest = await coreApi.readGuestPage(token);
      const until = guest.regular
        ? 'You are saved as a regular, so this stays until you or the host stops it. Your channel is only read during sessions.'
        : 'It stops by itself when the session ends, and everything about your channel is deleted.';
      sendPage(res, {
        title: 'What you share',
        body: `<div class="panel"><h1>You are sharing, ${esc(guest.name)}</h1><p>The host sees:</p>${SHARED_LIST}<p>${until}</p><p class="muted">Keep this page: it is the only place with your stop button. You can also disconnect the app in your Twitch settings under Connections.</p><form method="post" action="/guest/manage/${esc(token)}/stop"><button>Stop sharing now</button></form></div>`,
      });
    }),
  );

  app.post(
    '/guest/manage/:token/stop',
    page(async (req, res) => {
      if (!TOKEN_RE.test(req.params.token)) return problem(res, 'This link does not work.', 404);
      await coreApi.stopGuest(req.params.token);
      sendPage(res, {
        title: 'Sharing stopped',
        body: '<div class="panel"><h1>Sharing has stopped</h1><p>Your sign-in is being revoked at Twitch and everything about your channel is being deleted. You can close this page.</p></div>',
      });
    }),
  );

  app.get(
    '/guest/:token',
    page(async (req, res) => {
      const { token } = req.params;
      if (!TOKEN_RE.test(token)) return problem(res, 'This link does not work.', 404);
      const state = randomBytes(24).toString('hex');
      const invite = await coreApi.readInvite(token, state);
      res.cookie(INVITE_COOKIE, `${state}.${token}`, {
        httpOnly: true,
        sameSite: 'lax',
        secure: process.env.NODE_ENV === 'production',
        maxAge: 10 * 60 * 1000,
        path: '/guest',
      });
      sendPage(res, {
        title: 'Playing together',
        body: `<div class="panel"><h1>${esc(invite.host)} invites ${esc(invite.login)}</h1><p>While you play together, your chat can join in with game effects. If you sign in with Twitch, ${esc(invite.host)} can see:</p>${SHARED_LIST}<p>Nothing else: no messages in your name, no changes to your channel, no email address.</p><p>${invite.regular ? 'You are being saved as a regular: this stays until one of you stops it.' : 'It ends with the session, and then everything about your channel is deleted.'} You get a page where you can stop it at any time.</p><p><a class="button" href="${esc(invite.authorizeUrl)}">Sign in with Twitch</a></p><p class="muted">Sign in as ${esc(invite.login)}. The link works once.</p></div>`,
      });
    }),
  );
}
