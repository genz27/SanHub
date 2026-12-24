export type WriteStep = {
  sql: string;
  params: unknown[];
  requireChange?: string;
};

export type MutationResult = { affectedRows: number; insertId?: number | bigint };
export type QueryResult = [unknown[] | MutationResult, unknown];

export interface DatabaseAdapter {
  execute(sql: string, params?: unknown[]): Promise<QueryResult>;
  writeAtomically(steps: WriteStep[]): Promise<number[]>;
  close(): Promise<void>;
}

export function createDatabaseAdapter(): DatabaseAdapter {
  const dbType = process.env.DB_TYPE || 'sqlite';

  if (dbType === 'mysql') {
    const { MySQLAdapter } = require('./db-adapter-mysql') as typeof import('./db-adapter-mysql');
    return new MySQLAdapter();
  }

  const { SQLiteAdapter } = require('./db-adapter-sqlite') as typeof import('./db-adapter-sqlite');
  return new SQLiteAdapter();
}
