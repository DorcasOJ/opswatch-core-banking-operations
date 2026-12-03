import pg from 'pg';
import type { Query, Store } from '../shared/store.ts';
import type { TableName, Tables } from '../shared/types.ts';

// BIGINT arrives as a string by default. Kobo amounts here are well inside the safe integer range.
pg.types.setTypeParser(20, Number);

const NAMES: Record<TableName, string> = {
  transactions: 'transactions', txnEvents: 'txn_events', apiCalls: 'api_calls',
  providerRecords: 'provider_records', reconExceptions: 'recon_exceptions', reversals: 'reversals',
  healthSamples: 'health_samples', alerts: 'alerts', notifications: 'notifications', auditLog: 'audit_log',
  simScripts: 'sim_scripts', simSettings: 'sim_settings',
};

const snake = (s: string) => s.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`);
const camel = (s: string) => s.replace(/_([a-z0-9])/g, (_, c: string) => c.toUpperCase());

/** Column names come from our own types, but check them anyway before building SQL. */
function column(name: string): string {
  const c = snake(name);
  if (!/^[a-z][a-z0-9_]*$/.test(c)) throw new Error(`Invalid column ${name}`);
  return `"${c}"`;
}

function fromRow<T>(row: Record<string, unknown>): T {
  return Object.fromEntries(
    Object.entries(row).map(([k, v]) => [camel(k), v instanceof Date ? v.toISOString() : v]),
  ) as T;
}

interface Runner {
  query(text: string, values?: unknown[]): Promise<{ rows: Record<string, unknown>[]; rowCount: number | null }>;
}

export class PgStore implements Store {
  private pool: pg.Pool;
  private client: Runner;
  private inTransaction: boolean;

  constructor(pool: pg.Pool, client?: Runner) {
    this.pool = pool;
    this.client = client ?? (pool as unknown as Runner);
    this.inTransaction = Boolean(client);
  }

  private where<T>(q: Query<T>) {
    const values: unknown[] = [];
    const parts: string[] = [];
    for (const [k, v] of Object.entries(q.where ?? {})) {
      if (v === undefined) continue;
      values.push(v);
      parts.push(`${column(k)} = $${values.length}`);
    }
    if (q.since) {
      values.push(q.since.value);
      parts.push(`${column(q.since.column)} >= $${values.length}`);
    }
    if (q.search?.term) {
      values.push(`%${q.search.term.replace(/[\\%_]/g, '\\$&')}%`);
      const n = values.length;
      parts.push(`(${q.search.columns.map((c) => `${column(c)} ILIKE $${n}`).join(' OR ')})`);
    }
    return { sql: parts.length ? ` WHERE ${parts.join(' AND ')}` : '', values };
  }

  async list<K extends TableName>(table: K, q: Query<Tables[K]> = {}): Promise<Tables[K][]> {
    const { sql, values } = this.where(q);
    let text = `SELECT * FROM ${NAMES[table]}${sql}`;
    if (q.orderBy) text += ` ORDER BY ${column(q.orderBy.column)} ${q.orderBy.dir === 'asc' ? 'ASC' : 'DESC'}`;
    if (q.limit) text += ` LIMIT ${Math.trunc(q.limit)}`;
    if (q.offset) text += ` OFFSET ${Math.trunc(q.offset)}`;
    return (await this.client.query(text, values)).rows.map((r) => fromRow<Tables[K]>(r));
  }

  async count<K extends TableName>(table: K, q: Query<Tables[K]> = {}): Promise<number> {
    const { sql, values } = this.where(q);
    return Number((await this.client.query(`SELECT count(*) AS n FROM ${NAMES[table]}${sql}`, values)).rows[0]!.n);
  }

  async get<K extends TableName>(table: K, id: string): Promise<Tables[K] | undefined> {
    const lock = this.inTransaction ? ' FOR UPDATE' : '';
    const row = (await this.client.query(`SELECT * FROM ${NAMES[table]} WHERE id = $1${lock}`, [id])).rows[0];
    return row ? fromRow<Tables[K]>(row) : undefined;
  }

  async insert<K extends TableName>(table: K, row: Tables[K]): Promise<void> {
    const entries = Object.entries(row as object);
    await this.client.query(
      `INSERT INTO ${NAMES[table]} (${entries.map(([k]) => column(k)).join(', ')}) VALUES (${entries.map((_, i) => `$${i + 1}`).join(', ')})`,
      entries.map(([, v]) => (v !== null && typeof v === 'object' ? JSON.stringify(v) : v)),
    );
  }

  async update<K extends TableName>(table: K, id: string, patch: Partial<Tables[K]>): Promise<void> {
    const entries = Object.entries(patch as object).filter(([, v]) => v !== undefined);
    if (!entries.length) return;
    const result = await this.client.query(
      `UPDATE ${NAMES[table]} SET ${entries.map(([k], i) => `${column(k)} = $${i + 2}`).join(', ')} WHERE id = $1`,
      [id, ...entries.map(([, v]) => (v !== null && typeof v === 'object' ? JSON.stringify(v) : v))],
    );
    if (!result.rowCount) throw new Error(`No row ${id} in ${table}`);
  }

  async transaction<R>(fn: (s: Store) => Promise<R>): Promise<R> {
    if (this.inTransaction) return fn(this);
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      // One writer at a time: simple and safe at prototype scale.
      await client.query('SELECT pg_advisory_xact_lock(727001)');
      const result = await fn(new PgStore(this.pool, client as unknown as Runner));
      await client.query('COMMIT');
      return result;
    } catch (e) {
      await client.query('ROLLBACK');
      throw e;
    } finally {
      client.release();
    }
  }
}
