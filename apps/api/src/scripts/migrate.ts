import { runMigrations } from '../lib/migrate.js';
import { closePool } from '../db.js';

const count = await runMigrations((m) => console.log(m));
console.log(count ? `Applied ${count} migration(s)` : 'Database is up to date');
await closePool();
