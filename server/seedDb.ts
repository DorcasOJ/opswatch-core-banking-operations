// Recreates the schema and loads synthetic data. Destroys existing rows: demo databases only.
import { readFile } from 'node:fs/promises';
import pg from 'pg';
import { buildSeed } from '../shared/seed.ts';
import { OpsService } from '../shared/service.ts';
import type { TableName, Tables } from '../shared/types.ts';
import { PgStore } from './pgStore.ts';

export async function seedDatabase(pool: pg.Pool, now = Date.now()) {
  await pool.query(await readFile(new URL('../db/schema.sql', import.meta.url), 'utf8'));
  const store = new PgStore(pool);
  const data = buildSeed(now);
  // Transactions first: other tables reference them.
  await store.transaction(async (s) => {
    for (const table of Object.keys(data) as TableName[]) {
      for (const row of data[table]) await s.insert(table, row as Tables[typeof table]);
    }
  });
  await new OpsService(store, () => now).refresh();
}

if (process.argv[1]?.endsWith('seedDb.ts')) {
  if (!process.env.DATABASE_URL) throw new Error('Set DATABASE_URL');
  const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL });
  await seedDatabase(pool);
  await pool.end();
  console.log('Database seeded with synthetic data.');
}
