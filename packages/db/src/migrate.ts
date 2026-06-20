import { createLogger } from '@streamtool/shared';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { createDb } from './client.js';

const log = createLogger('db');

const db = createDb();
await migrate(db, { migrationsFolder: './drizzle' });
log.info('migrations applied');
process.exit(0);
