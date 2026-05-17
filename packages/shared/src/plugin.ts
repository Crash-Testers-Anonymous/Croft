/**
 * Plugin SDK contracts (Phase 13). Platform connectors, integrations, and
 * action steps all conform to one of these so a new one can be added by
 * writing a file and registering it — no core service internals change.
 */
import type { StreamEvent } from './types.js';

export type PluginType = 'platform' | 'integration' | 'action-step' | 'feature';

export interface PluginManifest {
  name: string;
  type: PluginType;
  version: string;
  /** Path to compiled JS entry point, relative to the plugin's own directory. */
  entry: string;
  /** JSON Schema describing this plugin's config shape, used to render the Dashboard's config form. */
  configSchema?: Record<string, unknown>;
  /** Optional path to namespaced Drizzle migrations this plugin owns. */
  migrations?: string;
}

export interface PlatformConnector<TConfig = unknown> {
  connect(config: TConfig): Promise<void>;
  disconnect(): Promise<void>;
  isConnected(): boolean;
}

export interface Integration<TConfig = unknown> {
  name: string;
  enable(config: TConfig): Promise<void>;
  disable(): Promise<void>;
  isConnected(): boolean;
}

export interface ActionStepContext {
  event: StreamEvent;
  getVariable(scope: 'global' | 'user', key: string, userId?: string): Promise<unknown>;
  setVariable(
    scope: 'global' | 'user',
    key: string,
    value: unknown,
    userId?: string,
  ): Promise<void>;
  emit(event: Omit<StreamEvent, 'id' | 'timestamp'>): Promise<void>;
  log(message: string): void;
}

export interface ActionStepResult {
  ok: boolean;
  error?: string;
  output?: unknown;
}

export interface ActionStep<TParams = Record<string, unknown>> {
  type: string;
  schema: Record<string, unknown>;
  execute(context: ActionStepContext, params: TParams): Promise<ActionStepResult>;
}
