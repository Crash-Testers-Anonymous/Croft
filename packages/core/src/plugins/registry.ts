import type { ActionStep } from '@streamtool/shared';
import { type PluginManifest, PluginRegistry } from '@streamtool/shared';

/** The one action-step registry core dispatches through — see Phase 13's PluginRegistry. */
export const actionStepRegistry = new PluginRegistry<ActionStep>();

export function registerActionStep(manifest: PluginManifest, step: ActionStep): void {
  actionStepRegistry.register(manifest, step);
}

export function listActionStepManifests(): PluginManifest[] {
  return actionStepRegistry.list().map((entry) => entry.manifest);
}
