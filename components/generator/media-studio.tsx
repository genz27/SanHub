'use client';

import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useSearchParams } from 'next/navigation';
import { useSession } from 'next-auth/react';
import { Composer, type Choice } from './media-composer';
import { useClearFailedTasks } from './use-clear-failed-tasks';
import { deleteGenerationRecord } from '@/lib/generation-delete';
import { fetchGenerationFeed } from '@/lib/generation-feed';
import { buildTaskFromGeneration, type PendingGenerationTask } from '@/lib/generation-state';
import type { MediaKind } from '@/lib/media-providers';
import { toast } from '@/components/ui/toaster';
import type { Generation } from '@/types';
import { ResultGallery, type Task } from './result-gallery';
import { useActiveMedia } from './use-active-media';

const Gallery = memo(ResultGallery);

type InitialFeed = { kind: MediaKind; completed: Generation[]; tasks: PendingGenerationTask[] };

function StudioView({ kind, models, referenceId, initial }: {
  kind: MediaKind; models: Choice[]; referenceId: string | null; initial?: InitialFeed;
}) {
  const [completed, setCompleted] = useState<Generation[]>(initial?.completed ?? []);
  const [tasks, setTasks] = useState<Task[]>(initial?.tasks ?? []);
  const [busyId, setBusyId] = useState<string | null>(null);
  const { clearingFailedTasks, clearFailedTasks, rejectDismissedFailedTasks } = useClearFailedTasks(setTasks);
  const [error, setError] = useState(false);
  const [loading, setLoading] = useState(!initial);
  const hasInitial = useRef(!!initial);
  const [reuseCount, setReuseCount] = useState(0);
  const version = useRef(0);
  const disposed = useRef(false);
  const { update } = useSession();
  const active = useMemo(() => tasks.filter(t => t.status === 'pending' || t.status === 'processing'), [tasks]);
  const refresh = useCallback(async () => {
    const current = ++version.current;
    try {
      const feed = await fetchGenerationFeed(24, kind, 200);
      if (disposed.current || current !== version.current) return;
      const failures = feed.generations.filter(g => g.status === 'failed').map(buildTaskFromGeneration);
      setTasks([...feed.pending, ...rejectDismissedFailedTasks(failures)]);
      setCompleted(feed.generations.filter(g => g.status === 'completed'));
      setError(false);
    } catch {
      if (current === version.current) setError(true);
    } finally {
      if (current === version.current) setLoading(false);
    }
  }, [kind, rejectDismissedFailedTasks]);
  useEffect(() => {
    disposed.current = false;
    let cancelled = false;
    if (!hasInitial.current) queueMicrotask(() => { if (!cancelled) void refresh(); });
    return () => { cancelled = true; disposed.current = true; };
  }, [refresh]);
  useActiveMedia(kind, active, pending => {
    setTasks(current => [...pending, ...current.filter(t => t.status === 'failed')]);
  }, async () => { await Promise.all([refresh(), update()]); });

  const switchMode = useCallback((mode: MediaKind, id?: string) => {
    const params = new URLSearchParams({ mode });
    if (id) params.set('referenceId', id);
    if (id && mode === kind) setReuseCount(value => value + 1);
    window.history.replaceState(null, '', '/create?' + params);
  }, [kind]);
  const reuse = useCallback((generation: Generation, mode: MediaKind) => switchMode(mode, generation.id), [switchMode]);

  const removeGeneration = useCallback(async (generation: Generation) => {
    if (busyId || !confirm('确认删除这条作品？删除后将无法继续访问。')) return;
    setBusyId(generation.id);
    try {
      await deleteGenerationRecord(generation.id);
      version.current++;
      setCompleted(current => current.filter(item => item.id !== generation.id));
      if (referenceId === generation.id) switchMode(kind);
      toast({ title: '作品已删除' });
    } catch {
      toast({ title: '删除作品失败', variant: 'destructive' });
    } finally {
      setBusyId(null);
    }
  }, [busyId, referenceId, switchMode, kind]);

  async function removeTask(id: string) {
    const task = tasks.find(item => item.id === id);
    if (!task) return;
    if (task.status === 'failed' || task.status === 'cancelled') return clearFailedTasks([task]);
    try {
      const response = await fetch('/api/user/tasks/' + encodeURIComponent(id), { method: 'DELETE' });
      if (!response.ok) throw new Error('取消失败');
    } catch {
      toast({ title: '无法取消，正在刷新任务状态', variant: 'destructive' });
    }
    await Promise.all([refresh(), update()]);
  }

  return (
    <div className="create-workspace mx-auto flex max-w-7xl flex-col">
      <div className="relative order-1 flex-[1_0_180px] overflow-hidden sm:flex-[1_0_244px]">
        <div className="absolute inset-0">
          {error && <button className="absolute inset-x-2 top-2 z-10 rounded-lg bg-card p-3 text-sm" onClick={() => void refresh()}>加载结果失败，点击重试</button>}
          {loading ? <div className="surface p-6 text-sm text-muted-foreground">正在加载作品…</div>
            : <Gallery generations={completed} tasks={tasks} onReuseGeneration={reuse}
                onRemoveGeneration={removeGeneration} busyGenerationId={busyId} onRemoveTask={removeTask}
                onClearFailedTasks={() => void clearFailedTasks(tasks)} clearingFailedTasks={clearingFailedTasks} />}
        </div>
      </div>
      <Composer key={reuseCount} kind={kind} models={models} referenceId={referenceId}
        onSwitch={switchMode} onSubmit={task => {
          version.current++;
          setLoading(false);
          setTasks(current => [task, ...current]);
        }} />
    </div>
  );
}

export function MediaStudio({ images, videos, initial }: {
  images: Choice[]; videos: Choice[]; initial?: InitialFeed;
}) {
  const firstFeed = useRef(initial);
  useEffect(() => { firstFeed.current = undefined; }, []);
  const params = useSearchParams();
  const kind = params.get('mode') === 'video' ? 'video' : 'image';
  useEffect(() => {
    if (params.get('mode') === kind) return;
    const query = new URLSearchParams(params);
    query.set('mode', kind);
    window.history.replaceState(null, '', '/create?' + query);
  }, [params, kind]);
  return <StudioView key={kind} kind={kind} models={kind === 'image' ? images : videos}
    initial={firstFeed.current?.kind === kind ? firstFeed.current : undefined}
    referenceId={params.get('referenceId')} />;
}
