import type { Pool, PoolConfig } from 'pg';
import type { DatabaseAdapter, QueryResult, WriteStep } from './db-adapter';

// The synchronous factory also runs under the Next.js server bundler.
// Load the CommonJS entry point so it cannot become a Promise via ESM interop.
const { Pool: PgPool, types } = require('pg') as typeof import('pg');

function positiveInteger(value: string | undefined, fallback: number) {
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : fallback;
}

// All application queries use positional question marks. Skip literal strings,
// quoted identifiers and comments. Provider/user content always goes in values.
export function postgresSql(sql: string) {
  let index = 0;
  return sql.replace(/'(?:''|[^'])*'|"(?:""|[^"])*"|--[^\n]*|\/\*[\s\S]*?\*\/|\?/g,
    token => token === '?' ? '$' + ++index : token);
}

function bindValues(params: unknown[]) {
  return params.map(value => typeof value === 'boolean' ? Number(value) : value ?? null);
}

function int8(value: string) {
  const number = Number(value);
  return Number.isSafeInteger(number) ? number : value;
}

function poolConfig(): PoolConfig {
  if (!process.env.PGDATABASE || !process.env.PGUSER) throw new Error('PGDATABASE and PGUSER are required');
  return {
    application_name: 'sanhub',
    max: Math.min(100, positiveInteger(process.env.PGPOOL_SIZE, 16)),
    connectionTimeoutMillis: positiveInteger(process.env.PGCONNECT_TIMEOUT_MS, 5000),
    idleTimeoutMillis: 30000,
    statement_timeout: positiveInteger(process.env.PGSTATEMENT_TIMEOUT_MS, 30000),
    lock_timeout: 5000,
    idle_in_transaction_session_timeout: 15000,
    keepAlive: true,
    options: '-c timezone=UTC',
    types: {
      getTypeParser(oid, format) {
        // Millisecond timestamps and COUNT(*) are int8. Never truncate larger values.
        if (oid === types.builtins.INT8 && format !== 'binary') return int8;
        return types.getTypeParser(oid, format);
      },
    },
  };
}

// Next.js can load route handlers in separate bundles within the same process.
const runtime = globalThis as typeof globalThis & { sanhubPgPool?: Pool };

export class PostgresAdapter implements DatabaseAdapter {
  private readonly pool: Pool;

  constructor() {
    if (!runtime.sanhubPgPool) {
      runtime.sanhubPgPool = new PgPool(poolConfig());
      runtime.sanhubPgPool.on('error', error => {
        console.error('[Postgres] Idle connection closed', (error as NodeJS.ErrnoException).code);
      });
    }
    this.pool = runtime.sanhubPgPool;
  }

  async execute(sql: string, params: unknown[] = []): Promise<QueryResult> {
    const response = await this.pool.query(postgresSql(sql), bindValues(params));
    const result = Array.isArray(response) ? response.at(-1) : response;
    if (!result) return [[], {}];
    if (result.fields.length || result.command === 'SELECT') return [result.rows, result.fields];
    return [{ affectedRows: result.rowCount ?? 0 }, result.fields];
  }

  async writeAtomically(steps: WriteStep[]): Promise<number[]> {
    const client = await this.pool.connect();
    let destroy = false;
    try {
      await client.query('BEGIN');
      const counts: number[] = [];
      for (const { sql, params, requireChange } of steps) {
        const { rowCount } = await client.query(postgresSql(sql), bindValues(params));
        if (requireChange && !rowCount) throw new Error(requireChange);
        counts.push(rowCount ?? 0);
      }
      await client.query('COMMIT');
      return counts;
    } catch (error) {
      try {
        await client.query('ROLLBACK');
      } catch {
        destroy = true;
      }
      throw error;
    } finally {
      client.release(destroy);
    }
  }

  async close() {
    if (runtime.sanhubPgPool === this.pool) {
      delete runtime.sanhubPgPool;
      await this.pool.end();
    }
  }
}
