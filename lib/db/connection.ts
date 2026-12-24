/* eslint-disable no-console */
import { createDatabaseAdapter, type DatabaseAdapter } from '../db-adapter';

// ========================================
// Shared adapter for this server runtime.
// ========================================

let adapter: DatabaseAdapter | null = null;

export function getAdapter(): DatabaseAdapter {
  if (!adapter) {
    adapter = createDatabaseAdapter();
    console.log(`[DB] Using database type: ${process.env.DB_TYPE || 'postgres'}`);
  }
  return adapter;
}

/**
 * Reset the adapter (for testing or configuration changes).
 */
export function resetAdapter(): void {
  adapter = null;
}
