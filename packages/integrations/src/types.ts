/**
 * The contract every integration in this service implements. This is the
 * extension point: adding a new integration means writing one file that
 * exports an IntegrationModule and adding it to the MODULES list in
 * integrations/index.ts — nothing else in this service changes.
 */
import type { Database } from '@streamtool/db';
import type { ActionStepResult, Integration, StreamEvent } from '@streamtool/shared';
import type { Router } from 'express';
import type { Redis } from 'ioredis';

export type { ActionStepResult } from '@streamtool/shared';

export type PublishEvent = (event: Omit<StreamEvent, 'id' | 'timestamp'>) => Promise<void>;

export interface IntegrationDeps {
  db: Database;
  /** This integration's own row from the `integrations` table — undefined if never configured. Secrets already decrypted. */
  config: Record<string, unknown>;
  publish: PublishEvent;
  /** The service's shared ioredis publisher connection — available for an integration's own bookkeeping (e.g. webhook replay-dedup via SET NX), not just event publishing. */
  redis: Redis;
}

export interface RunningIntegration extends Integration {
  /** Mount webhook/REST routes for this integration, under /integrations/<name>/. Only needed by webhook receivers and generic-connection instance CRUD. */
  registerRoutes?(router: Router): void;
  /** Handle an OutboundCommand whose type is one of this module's commandTypes. */
  handleCommand?(type: string, payload: Record<string, unknown>): Promise<ActionStepResult>;
  /** The reason the last connect attempt failed, if `isConnected()` is currently false — e.g. a
   * refused TCP connection, a bad password, a DNS failure. Surfaced by GET /integrations so the
   * Dashboard's Integrations page can show more than a bare "not connected" pill. Returns null
   * once connected, or for integrations that don't maintain a persistent connection at all. */
  lastError?(): string | null;
  /** Called every few seconds while enabled: picks up instances that were added, changed or removed
   * in the database. Only for modules with `instances`. */
  refresh?(): Promise<void>;
}

export interface IntegrationModule {
  /** Unique name — matches the `integrations.name` DB column and the route mount point. */
  name: string;
  /** JSON Schema for this integration's config, used to render the Dashboard's config form. */
  configSchema?: Record<string, unknown>;
  /** OutboundCommand types this integration handles, e.g. ['obs.command']. Used to route commands.ts without trial-and-error dispatch. */
  commandTypes?: string[];
  /** Config keys that hold secrets — encrypted before being written by the generic PUT /integrations/:name/config route, decrypted by registry.ts before create() is called. */
  secretFields?: string[];
  /** Has no settings or switch of its own, only a list of instances that each have one. So it is on
   * unless somebody switched it off. */
  instances?: boolean;
  create(deps: IntegrationDeps): RunningIntegration;
}
