import { createDb } from './client.js';
import { runMigrations } from './run-migrations.js'; // same-package relative import is fine here

const db = createDb();
await runMigrations(db);
process.exit(0);
