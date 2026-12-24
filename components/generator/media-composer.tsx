'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useSession } from 'next-auth/react';
import { Loader2, Sparkles } from 'lucide-react';
import { fetchGenerationSubmit } from '@/lib/generation-submit';
import { buildReusableImageReferenceFromId } from '@/lib/generation-reference';
import { resolveImageTarget, type ResolutionMap } from '@/lib/image-target';
import { MAX_REFERENCE_BYTES } from '@/lib/media-input';
import { providers, type MediaKind } from '@/lib/media-providers';
import { editTier, MAX_VIDEO_INPUT_BYTES, referenceError, videoReferenceLimits } from '@/lib/video-references';
import type { PendingGenerationTask } from '@/lib/generation-state';
import type { VideoDuration } from '@/types';
import { CustomSelect } from '@/components/ui/select-custom';
import { toast } from '@/components/ui/toaster';
import { CreateModeSwitcher } from './create-mode-switcher';
import { GenerationAdvancedPanel } from './generation-advanced-panel';
import { InlineToggle } from './inline-toggle';
import { OptionChipGroup } from './option-chip-group';
import { ReferenceImageInput, type ReferenceImageItem } from './reference-image-input';
import { ReferenceVideoInput, type Clip } from './reference-video-input';

export type Choice = {
  id: string; name: string; apiModel?: string; provider: string; description?: string; highlight?: boolean;
  ratios: { label: string; value: string }[]; defaultRatio: string;
  durations?: VideoDuration[]; defaultDuration?: string; sizes?: string[]; defaultSize?: string;
  resolutions?: ResolutionMap; qualityOptions?: string[]; multiple?: boolean;
  reference: boolean; required?: boolean; cost?: number; allowEmpty?: boolean;
};

const qualities = [
  { value: 'low', label: '低' }, { value: 'medium', label: '中' }, { value: 'high', label: '高' },
];

function readImage(file: File) {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(new Error('图片读取失败'));
    reader.readAsDataURL(file);
  });
}

function useUploads<T extends { file: File; preview: string }>() {
  const [items, setItems] = useState<T[]>([]);
  const active = useRef<T[]>([]);
  const replace = useCallback((next: T[]) => {
    for (const item of active.current) if (!next.includes(item)) URL.revokeObjectURL(item.preview);
    active.current = next;
    setItems(next);
  }, []);
  useEffect(() => () => active.current.forEach(item => URL.revokeObjectURL(item.preview)), []);
  return { items, replace, remove: (index: number) => replace(items.filter((_, i) => i !== index)) };
}

export function Composer({ kind, models, referenceId, onSubmit, onSwitch }: {
  kind: MediaKind; models: Choice[]; referenceId: string | null;
  onSubmit: (task: PendingGenerationTask) => void; onSwitch: (kind: MediaKind, id?: string) => void;
}) {
  const [selected, setSelected] = useState(() => (referenceId ? models.find(m => m.reference) : null) || models[0]);
  const [prompt, setPrompt] = useState('');
  const [ratio, setRatio] = useState(selected?.defaultRatio);
  const [duration, setDuration] = useState(selected?.defaultDuration);
  const [size, setSize] = useState(selected?.defaultSize);
  const [quality, setQuality] = useState('');
  const [keep, setKeep] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [reading, setReading] = useState(false);
  const locked = useRef(false);
  const { data: session } = useSession();
  const images = useUploads<ReferenceImageItem>();
  const clips = useUploads<Clip>();
  const video = kind === 'video';
  const limits = videoReferenceLimits(selected?.provider, selected?.apiModel, duration);
  const editing = limits.edit && clips.items.length > 0;
  const tier = editing ? editTier(selected.durations || [], clips.items[0].seconds)
    : selected?.durations?.find(d => d.value === duration);
  const cost = tier?.cost ?? selected?.cost;
  const reference = referenceId && selected?.reference
    ? buildReusableImageReferenceFromId(encodeURIComponent(referenceId)) : null;
  const maxImages = video ? limits.images : selected?.multiple ? 10 : 1;
  const resolution = selected && !video ? resolveImageTarget(selected.apiModel || '', selected.resolutions, ratio, size).size : null;
  const qualityOptions = selected?.provider === 'openai-compatible' && selected.apiModel?.startsWith('gpt-image-')
    ? qualities.filter(q => !selected.qualityOptions?.length || selected.qualityOptions.includes(q.value)) : [];
  const options = useMemo(() => models.map(m => ({
    value: m.id, label: m.name, description: m.description || providers[m.provider]?.label, highlight: m.highlight,
  })), [models]);
  const busy = submitting || reading;

  function clearMedia() {
    images.replace([]);
    clips.replace([]);
    if (referenceId) onSwitch(kind);
  }

  function choose(id: string) {
    const model = models.find(m => m.id === id);
    if (!model || id === selected?.id) return;
    setSelected(model);
    setRatio(model.defaultRatio);
    setSize(model.defaultSize);
    setDuration(model.defaultDuration);
    setQuality('');
    clearMedia();
  }

  function checkMedia(files: File[], videos: Clip[], nextDuration = duration) {
    const count = files.length + Number(!!reference);
    const settings = videoReferenceLimits(selected.provider, selected.apiModel, nextDuration);
    const bytes = [...files, ...videos.map(clip => clip.file)].reduce((n, f) => n + f.size, 0);
    let message;
    if (count > (video ? settings.images : maxImages)) message = '当前设置最多支持 ' + (video ? settings.images : maxImages) + ' 张参考图';
    else if (files.some(f => !f.size || f.size > MAX_REFERENCE_BYTES || !['image/jpeg', 'image/png', 'image/webp'].includes(f.type))) {
      message = '请使用 10 MB 以内的 JPG、PNG 或 WebP 图片';
    } else if (!video && bytes > MAX_VIDEO_INPUT_BYTES) {
      message = '参考图合计不能超过 32 MB';
    } else if (video && referenceError(settings, count, videos.map(c => c.seconds), bytes)) {
      message = bytes > settings.maxBytes ? '参考素材合计不能超过 ' + (settings.maxBytes / 1048576) + ' MB'
        : settings.edit ? '编辑视频时不能同时使用图片' : '请检查当前时长支持的视频数量与总时长';
    } else if (editing && !tier) message = '视频超出了已配置的时长档位';
    if (message) toast({ title: message, variant: 'destructive' });
    return !message;
  }

  async function submit() {
    if (locked.current || busy || !selected) return;
    if (!prompt.trim() && !selected.allowEmpty) return toast({ title: '请先输入提示词' });
    if (referenceId && !reference) return toast({ title: '当前模型不支持参考图，请切换模型或清除参考图' });
    if (selected.required && !images.items.length && !reference && !clips.items.length) return toast({ title: '请添加参考素材' });
    const uploads = images.items.map(item => item.file);
    if (!checkMedia(uploads, clips.items)) return;
    locked.current = true;
    setSubmitting(true);
    try {
      const fields = {
        modelId: selected.id, prompt: prompt.trim(), aspectRatio: editing ? undefined : ratio,
        duration: tier?.value, imageSize: size, quality: quality || undefined, referenceImageUrl: reference?.sourceUrl,
        clientRequestId: crypto.randomUUID?.() ?? Array.from(crypto.getRandomValues(new Uint32Array(4))).join('-'),
      };
      let body: BodyInit;
      if (video && (clips.items.length || uploads.length)) {
        const form = new FormData();
        for (const [key, value] of Object.entries(fields)) if (value != null) form.set(key, value);
        for (const file of uploads) form.append('files', file);
        for (const clip of clips.items) form.append('referenceVideos', clip.file);
        body = form;
      } else {
        const files = await Promise.all(uploads.map(async file => ({ mimeType: file.type, data: await readImage(file) })));
        body = JSON.stringify({ ...fields, images: video ? undefined : files });
      }
      const response = await fetchGenerationSubmit('/api/generate/' + (video ? 'sora' : 'image'), {
        method: 'POST', headers: typeof body === 'string' ? { 'Content-Type': 'application/json' } : undefined, body,
      });
      const payload = await response.json();
      if (!response.ok || !payload.data?.id) throw new Error(payload.error || '提交失败');
      onSubmit({ id: payload.data.id, prompt, type: payload.data.type, model: selected.apiModel,
        createdAt: Date.now(), status: 'pending' });
      if (!keep) {
        setPrompt('');
        clearMedia();
      }
      toast({ title: '已提交' + (video ? '视频' : '图片') + '生成任务' });
    } catch (error) {
      toast({ title: error instanceof Error ? error.message : '提交失败', variant: 'destructive' });
    } finally {
      locked.current = false;
      setSubmitting(false);
    }
  }

  return (
    <section className="surface order-2 mt-4 min-h-[15rem] shrink-0 overflow-visible">
      <div className="border-b border-border/70 px-3 py-2 sm:py-3">
        <CreateModeSwitcher mode={kind} disabled={busy} onChange={mode => { if (!busy && mode !== kind) onSwitch(mode); }} />
      </div>
      {selected && referenceId && !reference && (
        <button type="button" className="px-4 pt-3 text-xs text-amber-200" onClick={() => onSwitch(kind)}>
          当前模型不支持参考图，点击清除
        </button>
      )}
      {!selected && (
        <div className="flex flex-wrap items-center gap-3 px-4 pt-4 text-sm text-muted-foreground">
          暂无可用的{video ? '视频' : '图片'}模型
          {session?.user.role === 'admin' && <a href={'/admin/' + kind + '-channels'} className="text-foreground underline underline-offset-4">配置渠道与模型</a>}
        </div>
      )}
      <fieldset className="min-w-0 space-y-3 p-3 sm:p-4 disabled:opacity-60" disabled={!selected || busy}>
        <CustomSelect value={selected?.id || ''} options={options} disabled={!selected || busy} placeholder="选择模型" onValueChange={choose} />
        <div className="flex flex-col gap-4 sm:flex-row">
          {(selected?.reference || (video && limits.videos > 0)) && (
            <div className="flex flex-wrap items-start gap-3 sm:max-w-[45%]">
              {selected?.reference && !editing && (
                <ReferenceImageInput images={images.items} externalReference={reference}
                  emptyLabel={video ? '参考图/视频帧' : '参考图'} externalBadge="生成结果"
                  onClearExternalReference={() => onSwitch(kind)} onRemoveImage={images.remove}
                  listenForPaste={!busy} onAddFiles={files => {
                    if (busy || !checkMedia([...images.items.map(i => i.file), ...files], clips.items)) return false;
                    images.replace([...images.items, ...files.map(file => ({ file, preview: URL.createObjectURL(file) }))]);
                  }} />
              )}
              {video && limits.videos > 0 && !(limits.edit && (images.items.length || reference)) && (
                <ReferenceVideoInput clips={clips.items} limits={limits} onRemove={clips.remove} onBusy={setReading}
                  onAdd={items => {
                    const next = [...clips.items, ...items];
                    if (!checkMedia(images.items.map(i => i.file), next)) return false;
                    clips.replace(next);
                    return true;
                  }} />
              )}
            </div>
          )}
          <div className="relative min-w-0 flex-1">
            <textarea value={prompt} aria-label="提示词" maxLength={video ? 20000 : undefined}
              onChange={e => setPrompt(e.target.value)}
              placeholder={video ? '描述视频动态，或拖入图片生成图生视频...' : '描述你想要生成的图像...'}
              className="block max-h-[200px] min-h-[80px] w-full resize-none overflow-y-auto rounded-lg border border-border/70 bg-input/70 px-3 py-2 pb-5 text-sm text-foreground focus:border-border focus:outline-none focus:ring-2 focus:ring-ring/30" />
            <div className="pointer-events-none absolute bottom-1.5 right-2 select-none text-xs text-foreground/40">
              {prompt.length}{video && ' / 20000'}
            </div>
          </div>
        </div>
        {video && !!limits.videos && (
          <p className="text-[11px] text-muted-foreground">
            {editing ? '沿用原视频的时长与比例，按覆盖原片时长的最小档位计费' : limits.fps
              ? '24 fps · 视频合计不超过 30 秒 · 可用 @Image1、@Video1 指定素材'
              : limits.edit ? '参考图与视频编辑二选一' : '最多 ' + limits.images + ' 张图片、' + limits.videos + ' 段参考视频'}
            {' · 合计 ≤ ' + (limits.maxBytes / 1048576) + ' MB'}
          </p>
        )}
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
          {selected && !editing && <OptionChipGroup label="比例" value={ratio} onChange={setRatio} options={selected.ratios} />}
          {selected?.sizes && <OptionChipGroup label="尺寸" value={size || ''} onChange={setSize}
            options={selected.sizes.map(s => ({ value: s, label: s }))} />}
          {selected?.durations && !editing && (
            <OptionChipGroup label="时长" value={duration || ''} options={selected.durations}
              onChange={value => { if (checkMedia(images.items.map(i => i.file), clips.items, value)) setDuration(value); }} />
          )}
          {resolution && <span className="rounded-md border px-2 py-1 font-mono text-[11px] text-muted-foreground">{resolution}</span>}
          {cost != null && <span className="text-xs text-muted-foreground">{cost} 积分</span>}
          <GenerationAdvancedPanel>
            {!!qualityOptions.length && <OptionChipGroup label="质量" value={quality} onChange={setQuality}
              options={[{ value: '', label: '自动' }, ...qualityOptions]} />}
            <InlineToggle checked={keep} onCheckedChange={setKeep} label="保留输入" />
          </GenerationAdvancedPanel>
          <button type="button" onClick={() => void submit()} disabled={!selected || busy}
            className="ml-auto inline-flex h-9 items-center justify-center gap-2 rounded-lg bg-foreground px-5 text-sm font-medium text-background hover:opacity-90 disabled:opacity-50">
            {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Sparkles className="h-4 w-4" />}
            {submitting ? '提交中...' : reading ? '读取中...' : '立即生成'}
          </button>
        </div>
      </fieldset>
    </section>
  );
}
