'use client';

import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useSearchParams } from 'next/navigation';
import { useSession } from 'next-auth/react';
import { Composer, type Choice } from './media-composer';
import { useClearFailedTasks } from './use-clear-failed-tasks';
import { deleteGenerationRecord } from '@/lib/generation-delete';
import { fetchGenerationFeed } from '@/lib/generation-feed';
import { useMediaLinks } from '@/lib/use-media-links';
import { buildTaskFromGeneration, type PendingGenerationTask } from '@/lib/generation-state';
import type { MediaKind } from '@/lib/media-providers';
import { toast } from '@/components/ui/toaster';
import type { Generation } from '@/types';
import { ResultGallery, type Task } from './result-gallery';
import { useActiveMedia } from './use-active-media';

const Gallery = memo(ResultGallery);

type InitialFeed = { viewerId: string; completed: Generation[]; tasks: PendingGenerationTask[] };
type StudioProps = { models: Choice[]; initial?: InitialFeed };

export function MediaStudio({ models, initial }: StudioProps) {
  const { data } = useSession();
  const viewer = data?.user.id;
  if (!viewer) return null;
  return <ViewerStudio key={viewer} models={models} initial={initial?.viewerId === viewer ? initial : undefined} />;
}

function ViewerStudio({ models, initial }: StudioProps) {
  const params = useSearchParams();
  const referenceId = params.get('referenceId');
  const referenceVideoId = params.get('referenceVideoId');
  const requested = params.get('mode') === 'video' ? 'video' : 'image';
  const [selection, setSelection] = useState('');
  const compatible = models.filter(m => (!referenceId || m.reference) && (!referenceVideoId || m.videoReference));
  const selected = compatible.find(m => m.kind === requested && m.id === selection)
    || compatible.find(m => m.kind === requested) || compatible[0]
    || models.find(m => m.kind === requested) || models[0];
  const kind = selected?.kind || requested;
  const [completed, setCompleted] = useState<Generation[]>(initial?.completed ?? []);
  const extraIds = useMemo(() => [referenceId, referenceVideoId], [referenceId, referenceVideoId]);
  const links = useMediaLinks(completed, extraIds);
  const [tasks, setTasks] = useState<Task[]>(initial?.tasks ?? []);
  const [busyId, setBusyId] = useState<string | null>(null);
  const { clearingFailedTasks, clearFailedTasks, rejectDismissedFailedTasks } = useClearFailedTasks(setTasks);
  const [error, setError] = useState(false);
  const [loading, setLoading] = useState(!initial);
  const hasInitial = useRef(!!initial);
  const version = useRef(0);
  const disposed = useRef(false);
  const reading = useRef<AbortController>();
  const { update } = useSession();
  const active = useMemo(() => tasks.filter(t => t.status === 'pending' || t.status === 'processing'), [tasks]);
  const refresh = useCallback(async () => {
    const current = ++version.current;
    reading.current?.abort();
    const controller = new AbortController();
    reading.current = controller;
    try {
      const feed = await fetchGenerationFeed(36, 'all', 200, { signal: controller.signal });
      if (disposed.current || current !== version.current) return;
      const failures = feed.generations.filter(g => g.status === 'failed').map(buildTaskFromGeneration);
      setTasks([...feed.pending, ...rejectDismissedFailedTasks(failures)]);
      setCompleted(feed.generations.filter(g => g.status === 'completed'));
      setError(false);
    } catch {
      if (!disposed.current && current === version.current) setError(true);
    } finally {
      if (reading.current === controller) reading.current = undefined;
      if (!disposed.current && current === version.current) setLoading(false);
    }
  }, [rejectDismissedFailedTasks]);
  useEffect(() => {
    disposed.current = false;
    let cancelled = false;
    if (!hasInitial.current) queueMicrotask(() => { if (!cancelled) void refresh(); });
    return () => { cancelled = true; disposed.current = true; reading.current?.abort(); };
  }, [refresh]);
  useEffect(() => {
    const retry = () => void refresh();
    window.addEventListener('online', retry);
    return () => window.removeEventListener('online', retry);
  }, [refresh]);
  useActiveMedia('all', active, pending => {
    setTasks(current => [...pending, ...current.filter(t => t.status === 'failed')]);
  }, async () => { await Promise.all([refresh(), update()]); });

  // Patch only the requested part of the draft. Selecting a model must not detach either source.
  const updateDraft = useCallback((mode: MediaKind, patch: { image?: string | null; video?: string | null } = {}) => {
    const query = new URLSearchParams(window.location.search);
    query.set('mode', mode);
    for (const [name, value] of [['referenceId', patch.image], ['referenceVideoId', patch.video]] as const) {
      if (value === null) query.delete(name);
      else if (value) query.set(name, value);
    }
    window.history.replaceState(null, '', '/create?' + query);
  }, []);
  useEffect(() => {
    if (params.get('mode') !== kind) updateDraft(kind);
  }, [params, kind, updateDraft]);

  const reuse = useCallback((generation: Generation, source: MediaKind) => {
    const needsImage = source === 'image' || !!referenceId;
    const needsVideo = source === 'video' || !!referenceVideoId;
    const choices = models.filter(m => (!needsImage || m.reference) && (!needsVideo || m.videoReference));
    const target = selected && choices.includes(selected) ? selected
      : choices.find(m => m.kind === source) || choices[0];
    if (!target) return toast({ title: '暂无支持这些参考素材的模型，请检查已选素材' });
    setSelection(target.id);
    updateDraft(target.kind, { [source]: generation.id });
    if (source === 'video' ? referenceVideoId : referenceId) {
      toast({ title: source === 'video' ? '已替换来源视频' : '已替换来源图片' });
    }
  }, [models, selected, referenceId, referenceVideoId, updateDraft]);

  const removeGeneration = useCallback(async (generation: Generation) => {
    const message = generation.params.mediaExpiresAt
      ? '确认删除这条作品？已签发的临时链接最多还能使用 15 分钟。'
      : '确认删除这条作品？';
    if (busyId || !confirm(message)) return;
    setBusyId(generation.id);
    try {
      await deleteGenerationRecord(generation.id);
      version.current++;
      setCompleted(current => current.filter(item => item.id !== generation.id));
      if (referenceId === generation.id) updateDraft(kind, { image: null });
      if (referenceVideoId === generation.id) updateDraft(kind, { video: null });
      toast({ title: '作品已删除' });
    } catch {
      toast({ title: '删除作品失败', variant: 'destructive' });
    } finally {
      setBusyId(null);
    }
  }, [busyId, referenceId, referenceVideoId, updateDraft, kind]);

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
      <div className="relative order-1 flex-[1_0_144px] overflow-hidden min-[361px]:flex-[1_0_180px] sm:flex-[1_0_244px]">
        <div className="absolute inset-0">
          {error && <button className="absolute inset-x-2 top-2 z-10 rounded-lg bg-card p-3 text-sm" onClick={() => void refresh()}>加载结果失败，点击重试</button>}
          {loading ? <div className="surface p-6 text-sm text-muted-foreground">正在加载作品…</div>
            : <Gallery generations={links.items} tasks={tasks} onReuseGeneration={reuse}
                onRemoveGeneration={removeGeneration} busyGenerationId={busyId} onRemoveTask={removeTask}
                onClearFailedTasks={() => void clearFailedTasks(tasks)} clearingFailedTasks={clearingFailedTasks} />}
        </div>
      </div>
      <Composer models={models} selected={selected} referenceId={referenceId} referenceVideoId={referenceVideoId}
        sourceImageUrl={links.get(referenceId)?.resultUrl} sourceVideoUrl={links.get(referenceVideoId)?.resultUrl}
        onSelect={model => { setSelection(model.id); updateDraft(model.kind); }}
        onClearReference={source => updateDraft(kind, source ? { [source]: null } : { image: null, video: null })}
        onSubmit={task => {
          version.current++;
          reading.current?.abort();
          setLoading(false);
          setTasks(current => [task, ...current.filter(item => item.id !== task.id)]);
        }} />
    </div>
  );
}
