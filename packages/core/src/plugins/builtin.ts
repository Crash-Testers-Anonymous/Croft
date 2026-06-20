/**
 * Built-in action steps with real logic (as opposed to the dispatch-only
 * steps in dispatch.ts). Registered through the same ActionStep registry as
 * every other step — core "dogfoods" the Phase 13 plugin SDK for its own
 * first-party behavior rather than special-casing it.
 */
import type { Database } from '@streamtool/db';
import type { ActionStepContext, Platform } from '@streamtool/shared';
import { assertPublicUrl, runSandboxedCode } from '@streamtool/shared';
import type { Redis } from 'ioredis';
import { type CommandInfo, listCommands } from '../commands.js';
import { publishCommand } from '../redis.js';
import * as repo from '../repo.js';
import { CONNECTOR_BY_PLATFORM } from './platform-targets.js';
import { registerActionStep } from './registry.js';

// One action step can't pin an event handler slot indefinitely — bounds delay's `ms` and
// http.request's round-trip so a bad/malicious action can't stall the (bounded-concurrency, but
// still finite) event-handling pool forever.
const MAX_DELAY_MS = 5 * 60_000;
const HTTP_REQUEST_TIMEOUT_MS = 10_000;

// Twitch's chat message cap is ~500 chars; other connectors are at least as generous. Leaving
// headroom below that (rather than targeting it exactly) keeps chat.help's output comfortably
// under the limit even after whatever prefix/formatting a connector adds on top.
const CHAT_MESSAGE_MAX_LEN = 450;

/** Shared by chat.send and chat.help — both just need to get a rendered message out to one or
 * all connected chat platforms. Resolves 'all' the same way chat.send always has. */
async function sendChatMessage(
  publisher: Redis,
  targetPlatform: Platform | 'all' | undefined,
  contextPlatform: Platform,
  message: string,
): Promise<void> {
  const resolved = targetPlatform ?? contextPlatform;
  const platforms =
    resolved === 'all' ? (['twitch', 'youtube', 'tiktok'] as const) : ([resolved] as const);
  for (const platform of platforms) {
    const target = CONNECTOR_BY_PLATFORM[platform];
    if (!target) continue;
    await publishCommand(publisher, { target, type: 'chat.send', payload: { message } });
  }
}

/**
 * Renders the derived command list into one chat-appropriate message. Only commands with a
 * clean literal name are listed by name — a chatter can't type a regex pattern, and a
 * "complex"/ambiguous action has no single name to show — so those are silently omitted from
 * the rendered list rather than shown as a broken-looking entry (they're still visible on the
 * Dashboard's Commands page, which shows the raw pattern). Disabled commands are also omitted:
 * this is what fires in chat right now, not a full inventory.
 *
 * Truncates rather than silently overflowing the platform's message-length limit: once adding
 * the next command (plus room for a trailing "+N more") would cross CHAT_MESSAGE_MAX_LEN, it
 * stops and appends how many were left out, so the streamer sees the list was cut instead of the
 * platform (or connector) doing something unexpected with an oversized message.
 */
export function formatCommandsMessage(commands: CommandInfo[]): string {
  const names = commands
    .filter((c) => c.enabled && c.command)
    .map((c) => `!${c.command}`)
    .sort((a, b) => a.localeCompare(b));

  if (names.length === 0) return 'No commands are configured yet.';

  const prefix = 'Commands: ';
  const shown: string[] = [];
  let len = prefix.length;
  for (let i = 0; i < names.length; i++) {
    const sep = shown.length > 0 ? ', ' : '';
    const remainingAfterThis = names.length - i - 1;
    const reserve = remainingAfterThis > 0 ? ` +${remainingAfterThis} more`.length : 0;
    if (len + sep.length + names[i].length + reserve > CHAT_MESSAGE_MAX_LEN) break;
    shown.push(names[i]);
    len += sep.length + names[i].length;
  }

  const omitted = names.length - shown.length;
  return prefix + shown.join(', ') + (omitted > 0 ? ` +${omitted} more` : '');
}

export interface BuiltinStepDeps {
  db: Database;
  publisher: Redis;
  wsBroadcast: (message: unknown) => void;
}

export function registerBuiltinSteps(deps: BuiltinStepDeps): void {
  const { db, publisher, wsBroadcast } = deps;

  registerActionStep(manifest('chat.send'), {
    type: 'chat.send',
    schema: {
      type: 'object',
      properties: { message: { type: 'string' }, platform: { type: 'string' } },
    },
    async execute(context: ActionStepContext, params) {
      const message = String(params.message ?? '');
      const targetPlatform = params.platform as Platform | 'all' | undefined;
      await sendChatMessage(publisher, targetPlatform, context.event.platform, message);
      return { ok: true };
    },
  });

  // Built-in listing companion to chat.send: a streamer wires this up themselves (trigger =
  // chat.command "help" or similar, step = chat.help) the same way as any other action — this
  // just registers the step type, it doesn't create the action for them. Reuses the same
  // command-derivation function (commands.ts) the Dashboard's /commands page and public-api's
  // public endpoint consume, in-process rather than round-tripping through core's own HTTP API.
  registerActionStep(manifest('chat.help'), {
    type: 'chat.help',
    schema: {
      type: 'object',
      properties: { platform: { type: 'string' } },
    },
    async execute(context: ActionStepContext, params) {
      const commands = await listCommands(db);
      const message = formatCommandsMessage(commands);
      const targetPlatform = params.platform as Platform | 'all' | undefined;
      await sendChatMessage(publisher, targetPlatform, context.event.platform, message);
      return { ok: true, output: { message } };
    },
  });

  registerActionStep(manifest('websocket.broadcast'), {
    type: 'websocket.broadcast',
    schema: { type: 'object', properties: { payload: {} } },
    async execute(_context, params) {
      wsBroadcast(params.payload ?? params);
      return { ok: true };
    },
  });

  registerActionStep(manifest('variable.get'), {
    type: 'variable.get',
    schema: {
      type: 'object',
      properties: { scope: { enum: ['global', 'user'] }, key: { type: 'string' } },
    },
    async execute(context, params) {
      const scope = (params.scope as 'global' | 'user') ?? 'global';
      const userId = scope === 'user' ? context.event.source.userId : undefined;
      const value = await repo.getVariable(db, scope, String(params.key), userId);
      return { ok: true, output: value };
    },
  });

  registerActionStep(manifest('variable.set'), {
    type: 'variable.set',
    schema: {
      type: 'object',
      properties: { scope: { enum: ['global', 'user'] }, key: { type: 'string' }, value: {} },
    },
    async execute(context, params) {
      const scope = (params.scope as 'global' | 'user') ?? 'global';
      const userId = scope === 'user' ? context.event.source.userId : undefined;
      await repo.setVariable(db, scope, String(params.key), params.value, userId);
      return { ok: true };
    },
  });

  registerActionStep(manifest('points.add'), {
    type: 'points.add',
    schema: { type: 'object', properties: { amount: { type: 'number' } } },
    async execute(context, params) {
      const balance = await repo.adjustLoyaltyBalance(
        db,
        context.event.platform,
        context.event.source.userId,
        context.event.source.username,
        Number(params.amount ?? 0),
      );
      return { ok: true, output: { balance } };
    },
  });

  registerActionStep(manifest('points.subtract'), {
    type: 'points.subtract',
    schema: { type: 'object', properties: { amount: { type: 'number' } } },
    async execute(context, params) {
      const balance = await repo.adjustLoyaltyBalance(
        db,
        context.event.platform,
        context.event.source.userId,
        context.event.source.username,
        -Number(params.amount ?? 0),
      );
      return { ok: true, output: { balance } };
    },
  });

  registerActionStep(manifest('points.redeem'), {
    type: 'points.redeem',
    schema: { type: 'object', properties: { itemId: { type: 'number' } } },
    async execute(context, params) {
      const result = await repo.redeemStoreItem(
        db,
        Number(params.itemId),
        context.event.platform,
        context.event.source.userId,
        context.event.source.username,
      );
      if (
        result.ok &&
        result.item?.fulfillmentType === 'action_trigger' &&
        result.item.linkedActionId
      ) {
        context.log(
          `points.redeem: item ${result.item.id} fired linked action ${result.item.linkedActionId}`,
        );
        // Linked-action execution is wired up by the executor, which owns running whole actions;
        // this step only records the redemption and reports which action should fire next.
        return { ok: true, output: { linkedActionId: result.item.linkedActionId } };
      }
      return result.ok ? { ok: true } : { ok: false, error: result.error };
    },
  });

  registerActionStep(manifest('delay'), {
    type: 'delay',
    schema: { type: 'object', properties: { ms: { type: 'number' } } },
    async execute(_context, params) {
      const ms = Math.min(Math.max(0, Number(params.ms ?? 0)), MAX_DELAY_MS);
      await new Promise((resolve) => setTimeout(resolve, ms));
      return { ok: true };
    },
  });

  registerActionStep(manifest('conditional'), {
    type: 'conditional',
    schema: { type: 'object', properties: { field: { type: 'string' }, equals: {} } },
    async execute(context, params) {
      const actual = (context.event.data as Record<string, unknown>)?.[String(params.field)];
      const matched = actual === params.equals;
      return { ok: true, output: { matched } };
    },
  });

  registerActionStep(manifest('http.request'), {
    type: 'http.request',
    schema: {
      type: 'object',
      properties: { url: { type: 'string' }, method: { type: 'string' }, body: {} },
    },
    async execute(_context, params) {
      try {
        const url = String(params.url ?? '');
        await assertPublicUrl(url);
        const response = await fetch(url, {
          method: String(params.method ?? 'GET'),
          headers: { 'content-type': 'application/json' },
          body: params.body ? JSON.stringify(params.body) : undefined,
          signal: AbortSignal.timeout(HTTP_REQUEST_TIMEOUT_MS),
        });
        return { ok: response.ok, output: { status: response.status } };
      } catch (err) {
        return { ok: false, error: (err as Error).message };
      }
    },
  });

  registerActionStep(manifest('code.execute'), {
    type: 'code.execute',
    schema: { type: 'object', properties: { code: { type: 'string' } } },
    async execute(context, params) {
      const result = await runSandboxedCode(String(params.code ?? ''), {
        event: context.event,
        variables: {
          get: (scope, key, userId) => context.getVariable(scope, key, userId),
          set: (scope, key, value, userId) => context.setVariable(scope, key, value, userId),
        },
        emit: (event) => context.emit(event as never),
      });
      for (const line of result.logs) context.log(`[code.execute] ${line}`);
      return result.ok
        ? { ok: true, output: result.returnValue }
        : { ok: false, error: result.error };
    },
  });
}

function manifest(name: string) {
  return { name, type: 'action-step' as const, version: '0.1.0', entry: 'builtin' };
}
