import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { OpsService } from '../shared/service.ts';
import { createApp } from './app.ts';
import { seedDatabase } from './seedDb.ts';
import { PgStore } from './pgStore.ts';

function required(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`Set ${name} (see .env.example)`);
  return value;
}

const pool = new pg.Pool({ connectionString: required('DATABASE_URL') });
// First start on an empty database (e.g. a fresh Docker volume): create the schema and demo data.
// Never runs against a database that already has the schema, so restarts keep their data.
if (process.env.AUTO_SEED === 'true') {
  const { rows } = await pool.query("SELECT to_regclass('public.transactions') AS t");
  if (!rows[0]?.t) {
    await seedDatabase(pool);
    console.log('Empty database: schema created and demo data loaded.');
  }
}
const ops = new OpsService(new PgStore(pool));
const allowSimulation = process.env.ALLOW_SIMULATION === 'true';
const webFile = fileURLToPath(new URL('../dist/index.html', import.meta.url));

const app = createApp(ops, {
  jwtSecret: required('JWT_SECRET'),
  demoPassword: required('DEMO_PASSWORD'),
  serviceKey: required('SERVICE_KEY'),
  allowSimulation,
  webFile: existsSync(webFile) ? webFile : undefined,
});

// Background job: detect mismatches, raise or clear alerts and escalate overdue ones.
// With simulation on it also generates payments. A slow run is never overlapped by the next.
let running = false;
async function tick() {
  if (running) return;
  running = true;
  try {
    if (allowSimulation) await ops.tick();
    else await ops.refresh();
  } catch (e) {
    console.error('Background job failed', e);
  } finally {
    running = false;
  }
}

const port = Number(process.env.PORT ?? 3000);
await tick();
setInterval(tick, allowSimulation ? 10_000 : 60_000);
app.listen(port, () => console.log(`Ops dashboard on http://localhost:${port}`));
