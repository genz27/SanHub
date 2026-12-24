import type { Generation } from '@/types';
import { isPostgres } from '../db-adapter';
import { cache, CacheKeys, invalidateUserCache } from '../cache';
import { getAdapter } from './connection';
import { invalidateGenerationLookups } from './generation-cache';
import { ensureDatabase } from './ready';

function invalidateGenerationWriteCaches(
  id: string,
  userId: string | undefined,
  status?: Generation['status']
): void {
  invalidateGenerationLookups([id]);

  const settled =
    status === 'completed' || status === 'failed' || status === 'cancelled';

  if (!userId) {
    cache.delete(CacheKeys.PENDING_COUNT);
    cache.deleteByPrefix(CacheKeys.USER_GENERATIONS);
    cache.deleteByPrefix(CacheKeys.PENDING_GENERATIONS);
    return;
  }

  cache.delete('status:video:' + userId);
  cache.deleteByPrefix(`${CacheKeys.PENDING_GENERATIONS}${userId}:`);
  if (!settled) {
    return;
  }

  cache.delete(CacheKeys.PENDING_COUNT);
  cache.deleteByPrefix(`${CacheKeys.USER_GENERATIONS}${userId}:`);
  cache.deleteByPrefix(`${CacheKeys.DAILY_USAGE}${userId}:`);
}

export async function updateGeneration(
  id: string,
  updates: Partial<Pick<Generation, 'status' | 'resultUrl' | 'errorMessage' | 'params' | 'balancePrecharged' | 'balanceRefunded'>>,
  userId?: string
): Promise<boolean> {
  await ensureDatabase();
  const db = getAdapter();

  const fields: string[] = ['updated_at = ?'];
  const values: unknown[] = [Date.now()];

  if (updates.status !== undefined) {
    fields.push('status = ?');
    values.push(updates.status);
  }
  if (updates.resultUrl !== undefined) {
    fields.push('result_url = ?');
    values.push(updates.resultUrl);
  }
  if (updates.params !== undefined) {
    fields.push('params = ?');
    values.push(JSON.stringify(updates.params));
  }
  if (updates.balancePrecharged !== undefined) {
    fields.push('balance_precharged = ?');
    values.push(updates.balancePrecharged ? 1 : 0);
  }
  if (updates.balanceRefunded !== undefined) {
    fields.push('balance_refunded = ?');
    values.push(updates.balanceRefunded ? 1 : 0);
  }
  if (updates.errorMessage !== undefined) {
    fields.push('error_message = ?');
    values.push(updates.errorMessage);
  }

  const guards = ['id = ?'];
  values.push(id);
  if (userId) {
    guards.push('user_id = ?');
    values.push(userId);
  }
  if (updates.status) {
    guards.push(updates.status === 'processing' ? "status = 'pending'" : "status IN ('pending', 'processing')");
  }
  const [result] = await db.execute(
    `UPDATE generations SET ${fields.join(', ')} WHERE ${guards.join(' AND ')}`,
    values
  );
  if (!(result as { affectedRows: number }).affectedRows) return false;

  if (updates.status !== undefined) {
    invalidateGenerationWriteCaches(id, userId, updates.status);
  } else if (updates.resultUrl !== undefined || updates.params !== undefined) {
    invalidateGenerationLookups([id]);
  }
  return true;
}

export async function updateGenerationProgress(id: string, progress: number): Promise<void> {
  await ensureDatabase();
  const db = getAdapter();
  const safeProgress = Math.max(0, Math.min(100, Number(progress) || 0));

  // Cast the JSON value before comparing it. Text ordering would let 9 replace 80.
  const sql = isPostgres()
    ? `UPDATE generations
       SET params = jsonb_set(COALESCE(NULLIF(params, ''), '{}')::jsonb,
                              '{progress}', to_jsonb(CAST(? AS numeric)))::text,
           updated_at = ?
       WHERE id = ? AND status = 'processing'
         AND COALESCE(NULLIF(NULLIF(params, '')::json ->> 'progress', '')::numeric, 0) < ?`
    : `UPDATE generations
     SET params = COALESCE(
           JSON_SET(COALESCE(NULLIF(params, ''), '{}'), '$.progress', ?),
           params
         ),
         updated_at = ?
     WHERE id = ? AND status = 'processing'
       AND COALESCE(JSON_EXTRACT(params, '$.progress'), 0) < ?`;
  const [result] = await db.execute(sql, [safeProgress, Date.now(), id, safeProgress]);

  if ((result as { affectedRows: number }).affectedRows) invalidateGenerationLookups([id]);
}

export async function failOrCancelGeneration(
  id: string,
  userId: string,
  cost: number,
  status: 'failed' | 'cancelled',
  message?: string
): Promise<boolean> {
  await ensureDatabase();
  if (!Number.isSafeInteger(cost) || cost < 0) throw new Error('Invalid generation cost');
  const now = Date.now();
  const stale = 'Generation already settled';
  try {
    // Match admission lock order. A stale task rolls back the provisional credit.
    await getAdapter().writeAtomically([
      {
        sql: 'UPDATE users SET balance = balance + ?, updated_at = ? WHERE id = ?',
        params: [cost, now, userId],
        requireChange: 'Refund user not found',
      },
      {
        sql: `UPDATE generations SET status = ?, error_message = ?, balance_refunded = 1, updated_at = ?
              WHERE id = ? AND user_id = ? AND status IN ('pending', 'processing')
              AND cost = ? AND balance_precharged = 1 AND balance_refunded = 0`,
        params: [status, message ?? null, now, id, userId, cost],
        requireChange: stale,
      },
    ]);
  } catch (error) {
    if (error instanceof Error && error.message === stale) return false;
    throw error;
  }
  invalidateUserCache(userId);
  invalidateGenerationWriteCaches(id, userId, status);
  return true;
}
