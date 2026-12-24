import { cache, CacheKeys } from '../cache';
import { getAdapter } from './connection';
import { invalidateGenerationLookups } from './generation-cache';
import { ensureDatabase } from './ready';

async function removeTerminal(userId: string, ids?: string[], failedOnly = false): Promise<number> {
  if (ids?.length === 0) return 0;
  await ensureDatabase();
  const db = getAdapter();
  const status = failedOnly ? "status IN ('failed', 'cancelled')"
    : "(status IN ('completed', 'failed', 'cancelled') OR status IS NULL)";
  const media = "type IN ('sora-video', 'gemini-image', 'gitee-image', 'zimage-image', 'sora-image')";
  const where = 'user_id = ? AND ' + status + (ids ? '' : ' AND ' + media) +
    (ids ? ' AND id IN (' + ids.map(() => '?').join(',') + ')' : '');
  const params = [userId, ...(ids ?? [])];
  const [rows] = await db.execute('SELECT id FROM generations WHERE ' + where, params);
  const targets = (rows as { id: string }[]).map(row => row.id);
  if (!targets.length) return 0;

  // Freeze the set before cleanup so newly completed tasks keep their references.
  // Older MariaDB installations may have created the reference table under a
  // different database default. Collate only the inner, already filtered IDs.
  const refId = process.env.DB_TYPE === 'mysql'
    ? 'CONVERT(id USING utf8mb4) COLLATE utf8mb4_unicode_ci' : 'id';
  let deleted = 0;
  for (let start = 0; start < targets.length; start += 500) {
    const batch = targets.slice(start, start + 500);
    const filter = 'user_id = ? AND ' + status + ' AND id IN (' + batch.map(() => '?').join(',') + ')';
    const values = [userId, ...batch];
    const [, removed] = await db.writeAtomically([
      {
        sql: 'DELETE FROM generation_reference_assets WHERE generation_id IN (SELECT ' + refId + ' FROM generations WHERE ' + filter + ')',
        params: values,
      },
      { sql: 'DELETE FROM generations WHERE ' + filter, params: values },
    ]);
    deleted += removed;
    invalidateGenerationLookups(batch);
    cache.delete('status:video:' + userId);
    cache.deleteByPrefix(CacheKeys.DAILY_USAGE + userId + ':');
    cache.deleteByPrefix(CacheKeys.USER_GENERATIONS + userId + ':');
  }
  return deleted;
}

export async function deleteGeneration(id: string, userId: string): Promise<boolean> {
  return (await removeTerminal(userId, [id])) > 0;
}

export function deleteGenerations(ids: string[], userId: string) {
  return removeTerminal(userId, ids);
}

export function deleteAllUserGenerations(userId: string) {
  return removeTerminal(userId);
}

export function deleteAllFailedGenerations(userId: string) {
  return removeTerminal(userId, undefined, true);
}
