import type { TableName, Tables } from './types.ts';

export interface Query<T> {
  where?: Partial<T>;
  /** Rows whose time column is at or after this ISO timestamp. */
  since?: { column: keyof T & string; value: string };
  search?: { columns: (keyof T & string)[]; term: string };
  orderBy?: { column: keyof T & string; dir: 'asc' | 'desc' };
  limit?: number;
  offset?: number;
}

export interface Store {
  list<K extends TableName>(table: K, query?: Query<Tables[K]>): Promise<Tables[K][]>;
  count<K extends TableName>(table: K, query?: Query<Tables[K]>): Promise<number>;
  /** Inside a transaction, get() locks the row until commit. */
  get<K extends TableName>(table: K, id: string): Promise<Tables[K] | undefined>;
  insert<K extends TableName>(table: K, row: Tables[K]): Promise<void>;
  update<K extends TableName>(table: K, id: string, patch: Partial<Tables[K]>): Promise<void>;
  /** All writes inside fn succeed together or not at all. */
  transaction<R>(fn: (s: Store) => Promise<R>): Promise<R>;
}

export type Data = { [K in TableName]: Tables[K][] };

export const emptyData = (): Data => ({
  transactions: [], txnEvents: [], apiCalls: [], providerRecords: [], reconExceptions: [],
  reversals: [], healthSamples: [], alerts: [], notifications: [], auditLog: [], simScripts: [], simSettings: [],
});

type Row = Record<string, unknown>;

/** Used by the browser demo and the unit tests. */
export class MemoryStore implements Store {
  data: Data;
  private queue: Promise<unknown> = Promise.resolve();

  constructor(data: Data = emptyData()) {
    this.data = data;
  }

  private rows(table: TableName): Row[] {
    return this.data[table] as unknown as Row[];
  }

  private filter<K extends TableName>(table: K, q: Query<Tables[K]>): Row[] {
    const term = q.search?.term.toLowerCase();
    return this.rows(table).filter(
      (r) =>
        Object.entries(q.where ?? {}).every(([k, v]) => v === undefined || r[k] === v) &&
        (!q.since || String(r[q.since.column]) >= q.since.value) &&
        (!term || q.search!.columns.some((c) => String(r[c] ?? '').toLowerCase().includes(term))),
    );
  }

  async list<K extends TableName>(table: K, q: Query<Tables[K]> = {}): Promise<Tables[K][]> {
    const out = this.filter(table, q);
    if (q.orderBy) {
      const { column, dir } = q.orderBy;
      const sign = dir === 'asc' ? 1 : -1;
      out.sort((a, b) => sign * String(a[column]).localeCompare(String(b[column])));
    }
    const start = q.offset ?? 0;
    return structuredClone(out.slice(start, q.limit ? start + q.limit : undefined)) as unknown as Tables[K][];
  }

  async count<K extends TableName>(table: K, q: Query<Tables[K]> = {}): Promise<number> {
    return this.filter(table, q).length;
  }

  async get<K extends TableName>(table: K, id: string): Promise<Tables[K] | undefined> {
    const row = this.rows(table).find((r) => r.id === id);
    return row ? (structuredClone(row) as unknown as Tables[K]) : undefined;
  }

  async insert<K extends TableName>(table: K, row: Tables[K]): Promise<void> {
    if (this.rows(table).some((r) => r.id === (row as unknown as Row).id)) throw new Error(`Duplicate id in ${table}`);
    this.rows(table).push(structuredClone(row) as unknown as Row);
  }

  async update<K extends TableName>(table: K, id: string, patch: Partial<Tables[K]>): Promise<void> {
    if (table === 'auditLog') throw new Error('The audit log is append-only');
    const row = this.rows(table).find((r) => r.id === id);
    if (!row) throw new Error(`No row ${id} in ${table}`);
    Object.assign(row, structuredClone(patch));
  }

  transaction<R>(fn: (s: Store) => Promise<R>): Promise<R> {
    const run = this.queue.then(async () => {
      const snapshot = structuredClone(this.data);
      try {
        return await fn(this);
      } catch (e) {
        this.data = snapshot;
        throw e;
      }
    });
    this.queue = run.catch(() => undefined);
    return run;
  }
}
