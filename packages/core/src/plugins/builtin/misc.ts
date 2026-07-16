/**
 * Miscellaneous/generic builtin action steps that don't belong to any specific domain: delay,
 * conditional branching, WS broadcast, outbound HTTP requests, sandboxed custom code. Split out
 * of what used to be one 1,200+-line builtin.ts — see this directory's own index.ts for the
 * split rationale.
 */
import { assertPublicUrl } from '@streamtool/shared/net-guard';
import { runSandboxedCode } from '@streamtool/shared/sandbox';
import { registerActionStep } from '../registry.js';
import { type BuiltinStepDeps, HTTP_REQUEST_TIMEOUT_MS, MAX_DELAY_MS, manifest } from './shared.js';

export function registerMiscSteps(deps: BuiltinStepDeps): void {
  const { wsBroadcast } = deps;

  registerActionStep(manifest('websocket.broadcast'), {
    type: 'websocket.broadcast',
    schema: { type: 'object', properties: { payload: {} } },
    async execute(_context, params) {
      wsBroadcast(params.payload ?? params);
      return { ok: true };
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
