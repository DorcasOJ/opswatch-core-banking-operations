import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { OpsService } from '../shared/service.ts';
import { createApp } from './app.ts';
import { PgStore } from './pgStore.ts';

function required(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`Set ${name} (see .env.example)`);
  return value;
}

const pool = new pg.Pool({ connectionString: required('DATABASE_URL') });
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

// Background job: detect mismatches and raise or clear alerts every minute.
async function tick() {
  try {
    if (allowSimulation) await ops.heartbeat();
    else await ops.refresh();
  } catch (e) {
    console.error('Background job failed', e);
  }
}

const port = Number(process.env.PORT ?? 3000);
await tick();
setInterval(tick, 60_000);
app.listen(port, () => console.log(`Ops dashboard on http://localhost:${port}`));
