/** The one engine of this process. Action steps and routes are registered before it is known whether
 * a request will ever come, so they fetch it here. */
import type { Database } from '@streamtool/db';
import type { Redis } from 'ioredis';
import { GameEffects } from './engine.js';

let engine: GameEffects | null = null;

export function gameEffects(db: Database, redis: Redis): GameEffects {
  engine ??= new GameEffects(db, redis);
  return engine;
}
