/**
 * The connection for games without a console: mods, and the key press helper of the desktop app
 * (docs/develop/game-mod-protocol.md). They connect to us at /overlays/game-link, because this service is
 * the one a gaming PC can already reach. This is only a relay: core decides everything, sends an
 * operation over Redis, and gets the answer back through runGameOp().
 *
 * A connection has to send its token first. It is then tied to one game, and gets only that game's
 * operations.
 */
import { createHash } from 'node:crypto';
import type { Server } from 'node:http';
import { type Database, gameEffectGames } from '@streamtool/db';
import {
  createLogger,
  definitionProblem,
  type EffectDefinition,
  GAME_OP_COMMAND,
  type GameConnector,
  type GameOp,
  type GameOpResult,
  type OutboundCommand,
  runGameOp,
} from '@streamtool/shared';
import { eq } from 'drizzle-orm';
import type { Redis } from 'ioredis';
import { WebSocket, WebSocketServer } from 'ws';

const log = createLogger('overlays').child({ module: 'game-link' });

export const GAME_LINK_PATH = '/overlays/game-link';
const PROTOCOL = 1;
const HELLO_TIMEOUT_MS = 5000;
const RESULT_TIMEOUT_MS = 10_000;
const HEARTBEAT_MS = 20_000;
const STATUS_TTL_SECONDS = 60;
const MAX_MESSAGE_BYTES = 64 * 1024;
const MAX_WAITING = 20;
const MAX_EFFECTS = 100;
const STATUS_KEY = 'streamtool:game-link:';

type Result = Omit<GameOpResult, 'opId'>;

interface Link {
  ws: WebSocket;
  gameId: number;
  tokenHash: string;
  name: string;
  since: string;
  alive: boolean;
  waiting: Map<string, (result: Result) => void>;
}

const isText = (v: unknown, max: number): v is string => typeof v === 'string' && v.length <= max;

/** The effect list a mod announces, with everything we do not know left out. Bad entries are
 * dropped one by one, so one mistake does not hide the rest. */
export function readModEffects(raw: unknown): Array<Record<string, unknown>> {
  if (!Array.isArray(raw)) return [];
  const effects = [];
  for (const e of raw.slice(0, MAX_EFFECTS) as Array<Record<string, unknown>>) {
    if (!e || !isText(e.key, 32) || !/^[a-z][a-z0-9_]*$/.test(e.key)) continue;
    const seconds = Number(e.seconds ?? 0);
    if (!Number.isInteger(seconds) || seconds < 0 || seconds > 3600) continue;
    const params = (Array.isArray(e.params) ? e.params : []).map((p) => ({
      ...p,
      label: isText(p?.label, 40) ? p.label : p?.name,
      by: 'viewer',
    }));
    const definition = { mod: e.key, params } as EffectDefinition;
    try {
      if (definitionProblem(definition, 'mod', seconds)) continue;
    } catch {
      continue;
    }
    effects.push({
      key: e.key,
      name: isText(e.name, 60) && e.name.trim() ? e.name.trim() : e.key,
      description: isText(e.description, 200) ? e.description : '',
      kind: ['good', 'bad'].includes(String(e.kind)) ? e.kind : 'neutral',
      durationSeconds: seconds,
      definition,
    });
  }
  return effects;
}

/** What goes to the mod or helper for an operation. */
export function linkMessage(op: GameOp): Record<string, unknown> {
  const base = { id: op.opId, request: op.requestId };
  if (op.phase === 'check') return { type: 'check', ...base };
  if (op.phase === 'undo') return { type: 'stop', ...base, effect: op.mod?.effect };
  if (op.keys) return { type: 'keys', ...base, keys: op.keys, seconds: op.seconds ?? 0 };
  return { type: 'start', ...base, ...op.mod, seconds: op.seconds ?? 0 };
}

export class GameLinks {
  private readonly links = new Map<number, Link>();
  private readonly wss = new WebSocketServer({ noServer: true, maxPayload: MAX_MESSAGE_BYTES });
  private readonly heartbeat: NodeJS.Timeout;
  private waitingForHello = 0;

  constructor(
    private readonly db: Database,
    private readonly redis: Redis,
  ) {
    this.heartbeat = setInterval(() => this.beat(), HEARTBEAT_MS);
  }

  attach(server: Server): void {
    server.on('upgrade', (req, socket, head) => {
      if (new URL(req.url ?? '', 'http://internal').pathname !== GAME_LINK_PATH) return;
      if (this.waitingForHello >= MAX_WAITING) {
        socket.destroy();
        return;
      }
      this.wss.handleUpgrade(req, socket, head, (ws) => this.onConnection(ws));
    });
  }

  stop(): void {
    clearInterval(this.heartbeat);
    for (const link of this.links.values()) link.ws.close(1001, 'server is restarting');
  }

  private onConnection(ws: WebSocket): void {
    this.waitingForHello += 1;
    let link: Link | null = null;
    let greeted = false;
    const done = () => {
      if (greeted) return;
      greeted = true;
      this.waitingForHello -= 1;
      clearTimeout(timer);
    };
    const timer = setTimeout(() => ws.close(4001, 'no hello'), HELLO_TIMEOUT_MS);
    ws.on('error', (err) => log.warn('game link socket error', { error: err.message }));
    ws.on('close', () => {
      done();
      if (link) this.drop(link);
    });
    ws.on('pong', () => {
      if (link) link.alive = true;
    });
    ws.on('message', (raw) => {
      let message: Record<string, unknown>;
      try {
        message = JSON.parse(raw.toString());
      } catch {
        ws.close(4002, 'not JSON');
        return;
      }
      if (link) {
        this.onMessage(link, message);
        return;
      }
      if (greeted) return; // still looking the token up
      done();
      this.hello(ws, message).then(
        (l) => {
          link = l;
        },
        (err) => {
          log.error('game link hello failed', { error: err });
          ws.close(1011, 'try again');
        },
      );
    });
  }

  private async hello(ws: WebSocket, message: Record<string, unknown>): Promise<Link | null> {
    if (message?.type !== 'hello' || !isText(message.token, 200)) {
      ws.close(4001, 'hello with a token first');
      return null;
    }
    if (message.protocol !== PROTOCOL) {
      ws.close(4003, `this server speaks protocol ${PROTOCOL}`);
      return null;
    }
    const hash = createHash('sha256').update(message.token).digest('hex');
    const [game] = await this.db
      .select()
      .from(gameEffectGames)
      .where(eq(gameEffectGames.linkTokenHash, hash));
    if (!game) {
      ws.close(4001, 'unknown token');
      return null;
    }
    if (ws.readyState !== WebSocket.OPEN) return null;
    const link: Link = {
      ws,
      gameId: game.id,
      tokenHash: hash,
      name: isText(message.name, 60) ? message.name : 'unnamed',
      since: new Date().toISOString(),
      alive: true,
      waiting: new Map(),
    };
    this.links.get(game.id)?.ws.close(4000, 'replaced by a newer connection');
    this.links.set(game.id, link);
    if (game.connector === 'mod') {
      const effects = readModEffects(message.effects);
      await this.redis.set(`${STATUS_KEY}${game.id}:effects`, JSON.stringify(effects));
    }
    await this.report(link);
    ws.send(JSON.stringify({ type: 'welcome', protocol: PROTOCOL, game: game.name }));
    log.info('game link connected', { gameId: String(game.id) });
    return link;
  }

  private onMessage(link: Link, message: Record<string, unknown>): void {
    if (message?.type !== 'result' || typeof message.id !== 'string') return;
    const settle = link.waiting.get(message.id);
    if (!settle) return;
    const ok = message.ok === true;
    settle({
      ok,
      touched: ok || message.touched === true,
      ...(ok ? {} : { error: isText(message.error, 200) ? message.error : 'the game said no' }),
    });
  }

  private drop(link: Link): void {
    for (const settle of link.waiting.values()) {
      settle({ ok: false, touched: true, error: 'the connection to the game broke' });
    }
    if (this.links.get(link.gameId) !== link) return; // a newer one took over
    this.links.delete(link.gameId);
    void this.redis.del(`${STATUS_KEY}${link.gameId}`).catch(() => {});
  }

  private beat(): void {
    for (const link of this.links.values()) {
      if (!link.alive) {
        link.ws.terminate();
        continue;
      }
      link.alive = false;
      link.ws.ping();
      this.report(link).catch((err) => log.error('game link status failed', { error: err }));
      void this.checkToken(link).catch(() => {});
    }
  }

  /** A token that was renewed or a game that was deleted ends the old connection. */
  private async checkToken(link: Link): Promise<void> {
    const [game] = await this.db
      .select({ hash: gameEffectGames.linkTokenHash })
      .from(gameEffectGames)
      .where(eq(gameEffectGames.id, link.gameId));
    if (game?.hash !== link.tokenHash) link.ws.close(4001, 'this token no longer works');
  }

  private async report({ gameId, name, since }: Link): Promise<void> {
    const status = JSON.stringify({ name, since });
    await this.redis.set(`${STATUS_KEY}${gameId}`, status, 'EX', STATUS_TTL_SECONDS);
  }

  /** Commands for this service; anything but a game operation is not for us. */
  onCommand(command: OutboundCommand): void {
    if (command.target !== 'overlays' || command.type !== GAME_OP_COMMAND) return;
    const op = command.payload as unknown as GameOp;
    if (!(['mod', 'keys'] as GameConnector[]).includes(op.connector)) return;
    runGameOp(this.redis, op.opId, 'overlays', () => this.run(op)).catch((err) =>
      log.error('game operation failed', { opId: op.opId, error: err }),
    );
  }

  private run(op: GameOp): Promise<Result> {
    const link = this.links.get(op.gameId);
    if (link?.ws.readyState !== WebSocket.OPEN) {
      return Promise.resolve({ ok: false, touched: false, error: 'the game is not connected' });
    }
    return new Promise((resolve) => {
      const settle = (result: Result) => {
        clearTimeout(timer);
        link.waiting.delete(op.opId);
        resolve(result);
      };
      const timer = setTimeout(
        () => settle({ ok: false, touched: true, error: 'the game did not answer' }),
        RESULT_TIMEOUT_MS,
      );
      link.waiting.set(op.opId, settle);
      link.ws.send(JSON.stringify(linkMessage(op)));
    });
  }
}
