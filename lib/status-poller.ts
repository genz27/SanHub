import { withCache } from './cache';
import { getRecentSoraVideoGenerationsByUser } from './db/generation-sora-reads';
import type { Generation } from '@/types';

export type VideoStatusTask = {
  id: string;
  status: Generation['status'];
  createdAt: number;
  updatedAt: number;
  durationMs?: number;
  elapsedMs?: number;
};

export type VideoStatusSnapshot = {
  updatedAt: number;
  tasks: VideoStatusTask[];
};

function buildTaskSnapshot(generation: Generation, now: number): VideoStatusTask {
  const createdAt = Number(generation.createdAt) || 0;
  const updatedAt = Number(generation.updatedAt) || createdAt;
  const status = generation.status || 'pending';
  const isTerminal = status === 'completed' || status === 'failed' || status === 'cancelled';
  const durationMs = isTerminal ? Math.max(0, updatedAt - createdAt) : undefined;
  const elapsedMs = !isTerminal ? Math.max(0, now - createdAt) : undefined;

  return {
    id: generation.id,
    status,
    createdAt,
    updatedAt,
    durationMs,
    elapsedMs,
  };
}

export function getVideoStatusSnapshot(userId: string) {
  return withCache('status:video:' + userId, 5, async () => {
    const generations = await getRecentSoraVideoGenerationsByUser(userId, 3);
    const now = Date.now();
    return { updatedAt: now, tasks: generations.map(generation => buildTaskSnapshot(generation, now)) };
  });
}
