/* eslint-disable no-console */
import type { DatabaseAdapter, QueryResult, WriteStep } from './db-adapter';

export class SQLiteAdapter implements DatabaseAdapter {
  private db: any;
  private dbPath: string;
  private statements = new Map<string, any>();

  constructor() {
    this.dbPath = process.env.SQLITE_PATH || './data/sanhub.db';

    const fs = require('fs');
    const path = require('path');
    const dbDir = path.dirname(this.dbPath);
    if (!fs.existsSync(dbDir)) {
      fs.mkdirSync(dbDir, { recursive: true });
    }

    const Database = require('better-sqlite3');
    this.db = new Database(this.dbPath);
    this.db.pragma('journal_mode = WAL');
    this.db.pragma('synchronous = NORMAL');
    this.db.pragma('cache_size = -8000');
    this.db.pragma('temp_store = MEMORY');
    this.db.pragma('busy_timeout = 0');
  }

  private convertParams(params?: unknown[]): unknown[] {
    if (!params) return [];
    return params.map(p => {
      if (p === undefined) return null;
      if (p === true) return 1;
      if (p === false) return 0;
      if (Buffer.isBuffer(p) || p instanceof Uint8Array) return p;
      if (typeof p === 'object' && p !== null) return JSON.stringify(p);
      return p;
    });
  }

  // Keep synchronous waits short so a contending process cannot freeze the event loop.
  private async retryBusy<T>(work: () => T): Promise<T> {
    const deadline = Date.now() + 5000;
    let delay = 8;
    for (;;) {
      try {
        return work();
      } catch (error) {
        if (!(error as { code?: string }).code?.startsWith('SQLITE_BUSY') || Date.now() >= deadline) {
          throw error;
        }
        await new Promise(resolve => setTimeout(resolve, delay + Math.random() * 8));
        delay = Math.min(delay * 2, 50);
      }
    }
  }

  private statement(sql: string) {
    const cached = this.statements.get(sql);
    if (cached) return cached;
    const statement = this.db.prepare(this.convertSQLToSQLite(sql));
    if (this.statements.size >= 512) {
      this.statements.delete(this.statements.keys().next().value!);
    }
    this.statements.set(sql, statement);
    return statement;
  }

  async execute(sql: string, params?: unknown[]): Promise<QueryResult> {
    if (!sql.trim()) return [[], {}];
    const values = this.convertParams(params);
    return this.retryBusy<QueryResult>(() => {
      const stmt = this.statement(sql);
      if (stmt.reader) return [stmt.all(...values), {}];
      const result = stmt.run(...values);
      return [{ affectedRows: result.changes, insertId: result.lastInsertRowid }, {}];
    });
  }

  async writeAtomically(steps: WriteStep[]): Promise<number[]> {
    // No await inside the transaction on this shared connection.
    const execute = this.db.transaction(() => {
      const changed: number[] = [];
      for (const step of steps) {
        const result = this.statement(step.sql).run(...this.convertParams(step.params));
        changed.push(result.changes);
        if (step.requireChange && !result.changes) throw new Error(step.requireChange);
      }
      return changed;
    });
    return this.retryBusy(() => execute.immediate());
  }

  private convertSQLToSQLite(sql: string): string {
    sql = sql.replace(/BIGINT/gi, 'INTEGER');
    sql = sql.replace(/VARCHAR\(\d+\)/gi, 'TEXT');
    sql = sql.replace(/LONGTEXT/gi, 'TEXT');
    sql = sql.replace(/MEDIUMBLOB/gi, 'BLOB');
    sql = sql.replace(/LONGBLOB/gi, 'BLOB');
    sql = sql.replace(/\bJSON\b/gi, 'TEXT');
    sql = sql.replace(/ENUM\([^)]+\)/gi, 'TEXT');
    sql = sql.replace(/BOOLEAN/gi, 'INTEGER');
    sql = sql.replace(/AUTO_INCREMENT/gi, 'AUTOINCREMENT');
    sql = sql.replace(/,\s*INDEX\s+\w+\s*\([^)]+\)/gi, '');
    sql = sql.replace(/,\s*FOREIGN\s+KEY\s*\([^)]+\)\s*REFERENCES\s+\w+\s*\([^)]+\)(\s+ON\s+DELETE\s+CASCADE)?(\s+ON\s+UPDATE\s+CASCADE)?/gi, '');
    sql = sql.replace(/\s+ON\s+DELETE\s+CASCADE/gi, '');
    sql = sql.replace(/\s+ON\s+UPDATE\s+CASCADE/gi, '');
    sql = sql.replace(/,\s*\)/g, ')');
    sql = sql.replace(/,\s*,/g, ',');

    sql = sql.replace(
      /JSON_UNQUOTE\s*\(\s*JSON_EXTRACT\s*\(([^)]+)\)\s*\)/gi,
      'json_extract($1)'
    );
    sql = sql.replace(/JSON_EXTRACT\s*\(/gi, 'json_extract(');
    sql = sql.replace(/JSON_SET\s*\(/gi, 'json_set(');
    sql = sql.replace(/LEFT\s*\(\s*([^,]+),\s*(\d+)\s*\)/gi, 'substr($1, 1, $2)');

    return sql;
  }

  async close(): Promise<void> {
    this.statements.clear();
    this.db.close();
  }
}
