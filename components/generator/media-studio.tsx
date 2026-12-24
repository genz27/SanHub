'use client';

import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useSearchParams } from 'next/navigation';
import { useSession } from 'next-auth/react';
import { Image as ImageIcon, Video, Plus, X, Loader2 } from 'lucide-react';
import { fetchGenerationFeed } from '@/lib/generation-feed';
import { fetchGenerationSubmit } from '@/lib/generation-submit';
import { buildTaskFromGeneration, type PendingGenerationTask } from '@/lib/generation-state';
import { providers, type MediaKind } from '@/lib/media-providers';
import { toast } from '@/components/ui/toaster';
import type { Generation, VideoDuration } from '@/types';
import { ResultGallery } from './result-gallery';
import { useActiveMedia } from './use-active-media';

type Choice = {
  id: string; name: string; apiModel?: string; provider: string;
  ratios: { label: string; value: string }[]; defaultRatio: string;
  durations?: VideoDuration[]; defaultDuration?: string; sizes?: string[]; defaultSize?: string;
  reference: boolean; required?: boolean; cost?: number;
};
type Reference = { url: string; file?: File };
const Gallery = memo(ResultGallery);
const control = 'mt-2 w-full rounded-lg border border-white/10 bg-background px-3 py-2.5 text-sm text-foreground outline-none focus:border-white/40';
const modeLabels = { image: '图片', video: '视频' };

function readImage(file: File) {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(new Error('图片读取失败'));
    reader.readAsDataURL(file);
  });
}

function Composer({ kind, models, referenceId, onSubmit, onSwitch }: {
  kind: MediaKind; models: Choice[]; referenceId: string | null;
  onSubmit: (task: PendingGenerationTask) => void; onSwitch: (kind: MediaKind, id?: string) => void;
}) {
  const [selected, setSelected] = useState(() => (referenceId ? models.find(m => m.reference) : null) || models[0]);
  const [prompt, setPrompt] = useState('');
  const [ratio, setRatio] = useState(selected?.defaultRatio);
  const [duration, setDuration] = useState(selected?.defaultDuration);
  const [size, setSize] = useState(selected?.defaultSize);
  const [reference, setReference] = useState<Reference | undefined>(() => referenceId && selected?.reference
    ? { url: '/api/media/' + encodeURIComponent(referenceId) } : undefined);
  const [submitting, setSubmitting] = useState(false);
  const locked = useRef(false);
  const video = kind === 'video';
  const cost = selected?.durations?.find(d => d.value === duration)?.cost ?? selected?.cost;
  const { data: session } = useSession();

  useEffect(() => () => {
    if (reference?.file) URL.revokeObjectURL(reference.url);
  }, [reference]);

  function choose(model: Choice) {
    setSelected(model);
    setRatio(model.defaultRatio);
    setSize(model.defaultSize);
    setDuration(model.defaultDuration);
    setReference(undefined);
  }

  async function submit() {
    if (locked.current || !selected || !prompt.trim()) return;
    locked.current = true;
    setSubmitting(true);
    try {
      const files = reference?.file ? [{ mimeType: reference.file.type, data: await readImage(reference.file) }] : undefined;
      const response = await fetchGenerationSubmit('/api/generate/' + (video ? 'sora' : 'image'), {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          prompt: prompt.trim(), modelId: selected.id, aspectRatio: ratio, duration, imageSize: size,
          referenceImageUrl: reference?.file ? undefined : reference?.url,
          clientRequestId: crypto.randomUUID?.() ?? Array.from(crypto.getRandomValues(new Uint32Array(4))).join('-'),
          ...(video ? { files } : { images: files }),
        }),
      });
      const payload = await response.json();
      if (!response.ok || !payload.data?.id) throw new Error(payload.error || '提交失败');
      onSubmit({ id: payload.data.id, prompt, type: payload.data.type, model: selected.apiModel,
        createdAt: Date.now(), status: 'pending' });
      toast({ title: '已提交' + modeLabels[kind] + '生成任务' });
    } catch (error) {
      toast({ title: error instanceof Error ? error.message : '提交失败', variant: 'destructive' });
    } finally {
      locked.current = false;
      setSubmitting(false);
    }
  }

  return <section className="surface h-fit min-w-0 space-y-5 bg-card p-5 sm:p-6">
    <div className="flex gap-1 rounded-xl bg-background p-1">
      {(['image', 'video'] as const).map(value => {
        const Icon = value === 'image' ? ImageIcon : Video;
        return <button key={value} type="button" aria-pressed={kind === value} disabled={submitting}
          className={'flex flex-1 items-center justify-center gap-2 rounded-lg py-2.5 text-sm font-medium ' +
            (kind === value ? 'bg-foreground text-background' : 'text-muted-foreground hover:text-foreground')}
          onClick={() => { if (kind !== value) onSwitch(value); }}>
          <Icon size={16} strokeWidth={1.6} />{modeLabels[value]}
        </button>;
      })}
    </div>
    {!selected ? <div className="space-y-3 py-6 text-sm text-muted-foreground">
      <p>暂无可用的{modeLabels[kind]}模型。</p>
      {session?.user.role === 'admin' && <a className="text-foreground underline underline-offset-4" href={'/admin/' + kind + '-channels'}>配置渠道与模型</a>}
    </div> : <form className="space-y-5" onSubmit={event => { event.preventDefault(); void submit(); }}>
      <label className="block text-sm">模型
        <select className={control} value={selected.id} onChange={event => choose(models[event.target.selectedIndex])}>
          {models.map(m => <option key={m.id} value={m.id}>{providers[m.provider]?.label} · {m.name}</option>)}
        </select>
      </label>
      <label className="block text-sm">提示词
        <textarea className={control + ' min-h-32 resize-y leading-6'} required rows={5} value={prompt}
          onChange={event => setPrompt(event.target.value)}
          placeholder={video ? '描述画面、动作与镜头变化' : '描述主体、场景与光线'} />
      </label>
      {selected.reference && (reference
        ? <div className="flex items-center gap-3 text-sm">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={reference.url} className="h-16 w-16 rounded-lg object-cover" alt="参考图" />
          <span className="flex-1 truncate">{reference.file?.name || '已选参考图'}</span>
          <button type="button" aria-label="移除参考图" onClick={() => setReference(undefined)}><X size={18} /></button>
        </div>
        : <label className="flex cursor-pointer items-center gap-2 rounded-lg border border-dashed border-white/15 p-3 text-sm text-muted-foreground hover:text-foreground focus-within:ring-1">
          <Plus size={16} />添加参考图{selected.required ? '（必填）' : ''}
          <input className="sr-only" type="file" accept="image/jpeg,image/png,image/webp" onChange={event => {
            const file = event.target.files?.[0];
            event.target.value = '';
            if (!file) return;
            if (file.size > 10 * 1024 * 1024 || !['image/jpeg', 'image/png', 'image/webp'].includes(file.type)) {
              toast({ title: '请使用 10 MB 以内的 JPG、PNG 或 WebP 图片', variant: 'destructive' });
              return;
            }
            setReference({ file, url: URL.createObjectURL(file) });
          }} />
        </label>)}
      <div className="flex gap-3 text-sm">
        {!!selected.ratios.length && <label className="min-w-0 flex-1">画面比例
          <select className={control} value={ratio} onChange={event => setRatio(event.target.value)}>
            {selected.ratios.map(r => <option key={r.value} value={r.value}>{r.label}</option>)}
          </select>
        </label>}
        {!!selected.sizes?.length && <label className="min-w-0 flex-1">分辨率
          <select className={control} value={size} onChange={event => setSize(event.target.value)}>
            {selected.sizes.map(s => <option key={s}>{s}</option>)}
          </select>
        </label>}
        {!!selected.durations?.length && <label className="min-w-0 flex-1">时长
          <select className={control} value={duration} onChange={event => setDuration(event.target.value)}>
            {selected.durations.map(d => <option key={d.value} value={d.value}>{d.label}</option>)}
          </select>
        </label>}
      </div>
      <button type="submit" disabled={submitting || !prompt.trim() || (selected.required && !reference)}
        className="flex w-full items-center justify-center gap-2 rounded-lg bg-foreground py-3 text-sm font-medium text-background disabled:cursor-not-allowed disabled:opacity-45">
        {submitting && <Loader2 className="animate-spin" size={16} />}
        {submitting ? '提交中…' : '生成' + modeLabels[kind]}{cost != null && ' · ' + cost + ' 积分'}
      </button>
    </form>}
  </section>;
}

type InitialFeed = { kind: MediaKind; completed: Generation[]; tasks: PendingGenerationTask[] };

function StudioView({ kind, models, referenceId, initial }: {
  kind: MediaKind; models: Choice[]; referenceId: string | null; initial?: InitialFeed;
}) {
  const [completed, setCompleted] = useState<Generation[]>(initial?.completed ?? []);
  const [tasks, setTasks] = useState<PendingGenerationTask[]>(initial?.tasks ?? []);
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
      setTasks([...feed.pending, ...failures]);
      setCompleted(feed.generations.filter(g => g.status === 'completed'));
      setError(false);
    } catch {
      if (current === version.current) setError(true);
    } finally {
      if (current === version.current) setLoading(false);
    }
  }, [kind]);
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

  return <main className="mx-auto grid max-w-7xl items-start gap-5 lg:grid-cols-[minmax(300px,360px)_minmax(0,1fr)]">
    <Composer key={(referenceId || kind) + ':' + reuseCount} kind={kind} models={models} referenceId={referenceId}
      onSwitch={switchMode} onSubmit={task => {
        version.current++;
        setLoading(false);
        setTasks(current => [task, ...current]);
      }} />
    <div className="min-w-0 lg:h-[calc(100dvh-8rem)]">
      {error && <button className="mb-2 text-sm" onClick={() => void refresh()}>加载结果失败，点击重试</button>}
      {loading ? <div className="surface p-6 text-sm text-muted-foreground">正在加载作品…</div>
        : <Gallery generations={completed} tasks={tasks} onReuseGeneration={reuse} />}
    </div>
  </main>;
}

export function MediaStudio({ images, videos, initial }: {
  images: Choice[]; videos: Choice[]; initial?: InitialFeed;
}) {
  const firstFeed = useRef(initial);
  useEffect(() => { firstFeed.current = undefined; }, []);
  const params = useSearchParams();
  const kind = params.get('mode') === 'video' ? 'video' : 'image';
  return <StudioView key={kind} kind={kind} models={kind === 'image' ? images : videos}
    initial={firstFeed.current?.kind === kind ? firstFeed.current : undefined}
    referenceId={params.get('referenceId')} />;
}
