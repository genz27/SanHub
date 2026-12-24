import type { DailyLimitConfig, Generation } from '@/types';
import type { DailyUsageStats } from '@/lib/db/usage';
import { readApiJson } from './client-network';
import {
  type GenerationFeedKind,
  type PendingGenerationTask,
} from './generation-state';

export async function fetchGenerationFeed(
  recentLimit = 24,
  kind: GenerationFeedKind = 'all',
  pendingLimit = 50,
  options: { includeUsage?: boolean; signal?: AbortSignal } = {}
): Promise<{
  generations: Generation[];
  pending: PendingGenerationTask[];
  usage?: DailyUsageStats;
  limits?: DailyLimitConfig;
}> {
  const params = new URLSearchParams({
    page: '1',
    limit: String(recentLimit),
    status: 'feed',
    includePending: 'true',
    pendingLimit: String(pendingLimit),
  });
  if (kind !== 'all') {
    params.set('kind', kind);
  }
  if (options.includeUsage) {
    params.set('includeUsage', 'true');
  }
  const payload = await readApiJson<{
    data?: Generation[]; pending?: PendingGenerationTask[]; usage?: DailyUsageStats; limits?: DailyLimitConfig;
  }>('/api/user/history?' + params.toString(), { signal: options.signal });

  return {
    generations: payload.data || [],
    pending: payload.pending || [],
    usage: payload.usage,
    limits: payload.limits,
  };
}
