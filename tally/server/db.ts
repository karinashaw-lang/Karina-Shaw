import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

export interface Queryable {
  query<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<{ rows: T[] }>;
}

export interface Db extends Queryable {
  /** Run fn in a transaction; rolls back on throw. */
  tx<T>(fn: (q: Queryable) => Promise<T>): Promise<T>;
  close(): Promise<void>;
  kind: 'postgres' | 'pglite';
}

const schema = readFileSync(fileURLToPath(new URL('./schema.sql', import.meta.url)), 'utf8');

/**
 * DATABASE_URL → managed Postgres (production). Otherwise an embedded
 * Postgres (PGlite) on disk at PGLITE_DIR, or in memory with 'memory://'.
 */
export async function createDb(opts: { url?: string; pgliteDir?: string } = {}): Promise<Db> {
  const url = opts.url ?? process.env.DATABASE_URL;
  const db = url ? await pgDb(url) : await pgliteDb(opts.pgliteDir ?? process.env.PGLITE_DIR ?? './data/pglite');
  await migrate(db);
  return db;
}

async function migrate(db: Db) {
  await db.tx(async (q) => {
    await q.query('select pg_advisory_xact_lock(4242)');
    // pg's simple-query protocol runs the whole multi-statement file.
    await q.query(schema);
  });
}

async function pgDb(url: string): Promise<Db> {
  const pg = await import('pg');
  const Pool = pg.default?.Pool ?? pg.Pool;
  const ssl = /sslmode=require/.test(url) || process.env.PGSSL === '1' ? { rejectUnauthorized: false } : undefined;
  const pool = new Pool({ connectionString: url, ssl, max: 10 });
  return {
    kind: 'postgres',
    query: (sql, params) => pool.query(sql, params as unknown[]) as never,
    async tx(fn) {
      const client = await pool.connect();
      try {
        await client.query('begin');
        const out = await fn({ query: (s, p) => client.query(s, p as unknown[]) as never });
        await client.query('commit');
        return out;
      } catch (e) {
        await client.query('rollback').catch(() => {});
        throw e;
      } finally {
        client.release();
      }
    },
    close: () => pool.end(),
  };
}

async function pgliteDb(dir: string): Promise<Db> {
  const { PGlite } = await import('@electric-sql/pglite');
  const pg = dir === 'memory://' ? new PGlite() : new PGlite(dir);
  await pg.waitReady;
  const exec = async (q: { query: typeof pg.query; exec: typeof pg.exec }, sql: string, params?: unknown[]) => {
    if (!params?.length && sql.includes(';')) {
      const res = await q.exec(sql);
      return { rows: (res.at(-1)?.rows ?? []) as never[] };
    }
    const r = await q.query(sql, params as unknown[]);
    return { rows: r.rows as never[] };
  };
  return {
    kind: 'pglite',
    query: (sql, params) => exec(pg, sql, params),
    tx: (fn) => pg.transaction((t) => fn({ query: (s, p) => exec(t as never, s, p) })),
    close: () => pg.close(),
  };
}
