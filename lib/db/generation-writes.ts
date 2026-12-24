import type { Generation } from '@/types';
import { cache, CacheKeys, invalidateUserCache } from '../cache';
import { generateId } from '../utils';
import { getAdapter } from './connection';
import { getDailyLimitConfig } from './system-config-daily-limit';
import { invalidateGenerationLookups } from './generation-cache';
import { ensureDatabase } from './ready';

export async function saveGeneration(
  generation: Omit<Generation, 'id' | 'createdAt' | 'updatedAt'>,
  charge = false,
  id = generateId()
): Promise<Generation> {
  await ensureDatabase();
  const db = getAdapter();

  const now = Date.now();
  const gen: Generation = {
    ...generation,
    id,
    createdAt: now,
    updatedAt: now,
    balancePrecharged: generation.balancePrecharged ?? false,
    balanceRefunded: generation.balanceRefunded ?? false,
  };

  const columns = `INSERT INTO generations (id, user_id, type, prompt, params, result_url, cost, balance_precharged, balance_refunded, status, error_message, created_at, updated_at)`;
  const placeholders = '?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?';
  const insert = {
    sql: `${columns} VALUES (${placeholders})`,
    params: [
      gen.id,
      gen.userId,
      gen.type,
      gen.prompt,
      JSON.stringify(gen.params),
      gen.resultUrl,
      gen.cost,
      gen.balancePrecharged ? 1 : 0,
      gen.balanceRefunded ? 1 : 0,
      gen.status,
      gen.errorMessage || null,
      gen.createdAt,
      gen.updatedAt,
    ],
  };
  if (charge) {
    if (!Number.isSafeInteger(gen.cost) || gen.cost < 0 || !gen.balancePrecharged ||
        gen.balanceRefunded || gen.status !== 'pending') {
      throw new Error('Invalid generation charge');
    }
    const limits = await getDailyLimitConfig();
    const video = gen.type === 'sora-video';
    const limit = video ? limits.videoLimit : limits.imageLimit;
    const start = new Date(now).setHours(0, 0, 0, 0);
    const types = video ? "type = 'sora-video'" : "type IN ('sora-image', 'gemini-image', 'zimage-image', 'gitee-image')";
    // Serialize admission on the user row only. Roll back the charge if the insert is rejected.
    const admission = limit > 0 ? {
      sql: `${columns} SELECT ${placeholders} FROM (SELECT COUNT(*) AS used_count FROM generations WHERE user_id = ? AND created_at >= ?
           AND status != 'cancelled' AND ${types}) AS daily_usage WHERE used_count < ?`,
      params: [...insert.params, gen.userId, start, limit],
      requireChange: 'Daily limit reached',
    } : insert;
    await db.writeAtomically([
      {
        sql: 'UPDATE users SET balance = balance - ?, updated_at = ? WHERE id = ? AND disabled = 0 AND balance >= ?',
        params: [gen.cost, now, gen.userId, gen.cost],
        requireChange: 'Insufficient balance',
      },
      admission,
    ]);
    invalidateUserCache(gen.userId);
  } else {
    await db.execute(insert.sql, insert.params);
  }

  invalidateGenerationLookups([id]);
  if (gen.type === 'sora-video') cache.delete('status:video:' + gen.userId);
  cache.delete(CacheKeys.PENDING_COUNT);
  cache.deleteByPrefix(`${CacheKeys.DAILY_USAGE}${gen.userId}:`);
  cache.deleteByPrefix(`${CacheKeys.PENDING_GENERATIONS}${gen.userId}:`);
  if (gen.status !== 'pending' && gen.status !== 'processing') {
    cache.deleteByPrefix(`${CacheKeys.USER_GENERATIONS}${gen.userId}:`);
  }
  return gen;
}
