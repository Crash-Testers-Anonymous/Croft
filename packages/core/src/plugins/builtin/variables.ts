/**
 * Variable read/write builtin action steps. Split out of what used to be one 1,200+-line
 * builtin.ts — see this directory's own index.ts for the split rationale.
 */
import * as repo from '../../repo.js';
import { registerActionStep } from '../registry.js';
import { type BuiltinStepDeps, manifest } from './shared.js';

export function registerVariableSteps(deps: BuiltinStepDeps): void {
  const { db } = deps;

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
}
