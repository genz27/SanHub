'use client';

import { useEffect, useRef } from 'react';
import { readApiJson } from '@/lib/client-network';
import type { GenerationFeedKind, PendingGenerationTask } from '@/lib/generation-state';

// One request per visible page, irrespective of the number of active jobs.
export function useActiveMedia(
  kind: GenerationFeedKind,
  active: { id: string }[],
  onProgress: (pending: PendingGenerationTask[]) => void,
  onSettled: () => Promise<void>
) {
  const callbacks = useRef({ onProgress, onSettled });
  callbacks.current = { onProgress, onSettled };
  const ids = active.map(t => t.id).join(',');
  useEffect(() => {
    if (!ids) return;
    const controller = new AbortController();
    const expected = ids.split(',');
    let timer: ReturnType<typeof setTimeout>;
    let delay = 2000;
    let reading = false;
    async function poll() {
      if (reading || document.hidden || controller.signal.aborted) return;
      reading = true;
      try {
        const { data } = await readApiJson<{ data: PendingGenerationTask[] }>(
          '/api/user/tasks?limit=200&kind=' + kind, { signal: controller.signal, timeoutMs: 12000 }
        );
        if (controller.signal.aborted) return;
        const current = new Set(data.map(task => task.id));
        if (expected.some(id => !current.has(id))) {
          await callbacks.current.onSettled();
        } else {
          callbacks.current.onProgress(data);
        }
        delay = Math.min(6000, delay + 500);
      } catch {
        delay = Math.min(delay * 2, 60000);
      } finally {
        reading = false;
        if (!controller.signal.aborted && !document.hidden) timer = setTimeout(poll, delay);
      }
    }
    function visibility() {
      clearTimeout(timer);
      if (!document.hidden) void poll();
    }
    timer = setTimeout(poll, delay);
    document.addEventListener('visibilitychange', visibility);
    window.addEventListener('online', visibility);
    return () => {
      controller.abort();
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', visibility);
      window.removeEventListener('online', visibility);
    };
  }, [ids, kind]);
}
