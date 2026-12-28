'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { Film, Plus, Scissors, X } from 'lucide-react';
import { formatUploadLimit, videoSizeError, type VideoLimits } from '@/lib/video-references';
import { canTrimVideo, clipSeconds, PREVIEW_TOLERANCE_MS, type VideoTrim } from '@/lib/video-trim';
import { toast } from '@/components/ui/toaster';
import { videoResourceKey } from '@/components/ui/video-playback';
import { VideoTrimDialog } from './video-trim-dialog';

export type Clip = { file: File; preview: string; seconds: number; trim?: VideoTrim };
export type ClipMetadata = { id: string; seconds: number; width: number; height: number; trim?: VideoTrim };

async function loadClip(file: File, limits: VideoLimits, signal: AbortSignal): Promise<Clip> {
  const adjustable = canTrimVideo(limits);
  if (!adjustable && limits.maxVideoBytes && file.size > limits.maxVideoBytes) {
    throw new Error('每段参考视频不能超过 ' + formatUploadLimit(limits.maxVideoBytes));
  }
  if (!file.size || file.size > limits.maxBytes || (file.type !== 'video/mp4' && !(limits.mov && file.type === 'video/quicktime'))) {
    throw new Error('请检查视频格式和大小');
  }
  const preview = URL.createObjectURL(file);
  const video = document.createElement('video');
  video.preload = 'metadata';
  let timer: number | undefined;
  try {
    const seconds = await new Promise<number>((resolve, reject) => {
      const fail = () => reject(new Error('无法读取视频时长'));
      timer = window.setTimeout(fail, 10000);
      signal.onabort = fail;
      video.onloadedmetadata = () => resolve(video.duration);
      video.onerror = fail;
      video.src = preview;
    });
    if (!Number.isFinite(seconds) || seconds <= 0) throw new Error('无法读取视频时长');
    if (adjustable && seconds * 1000 < limits.minSeconds * 1000 - PREVIEW_TOLERANCE_MS) {
      throw new Error('参考视频至少需要 ' + limits.minSeconds + ' 秒');
    }
    if (!adjustable && (seconds < limits.minSeconds || seconds > limits.maxSeconds)) {
      throw new Error('视频时长应为 ' + (limits.minSeconds ? limits.minSeconds + '–' : '≤ ') + limits.maxSeconds + ' 秒');
    }
    const sizeError = !adjustable && videoSizeError(limits, video.videoWidth, video.videoHeight);
    if (sizeError) throw new Error(sizeError);
    return { file, preview, seconds };
  } catch (error) {
    URL.revokeObjectURL(preview);
    throw error;
  } finally {
    window.clearTimeout(timer);
    signal.onabort = null;
    video.onloadedmetadata = video.onerror = null;
    video.removeAttribute('src');
    video.load();
  }
}

type Segment = {
  index: number; key: string; src: string; seconds: number; trim?: VideoTrim;
};

const durationMs = (clip: Segment) => Math.round(clipSeconds(clip) * 1000);
const longest = (items: Segment[]) => items.reduce<Segment | undefined>((best, item) =>
  !best || durationMs(item) > durationMs(best) ? item : best, undefined);

export function ReferenceVideoInput({ clips, limits, onAdd, onRemove, onBusy, sourceId, sourceUrl, source,
  onMetadata, onClearSource, onTrim, disabled = false }: {
  sourceId: string | null; onMetadata: (value: ClipMetadata) => void; onClearSource: () => void;
  sourceUrl?: string;
  source?: ClipMetadata; onTrim: (index: number, trim: VideoTrim | undefined) => void; disabled?: boolean;
  clips: Clip[]; limits: VideoLimits; onAdd: (items: Clip[]) => boolean;
  onRemove: (index: number) => void; onBusy: (value: boolean) => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const sourceVideo = useRef<HTMLVideoElement>(null);
  const reported = useRef<ClipMetadata>();
  const reading = useRef<AbortController>();
  const [editing, setEditing] = useState<string>();
  const seen = useRef('');
  const offset = Number(!!sourceId);
  const count = clips.length + offset;
  const label = (index: number) => limits.fps ? '@Video' + (index + 1) : '视频 ' + (index + 1);
  const adjustable = canTrimVideo(limits) && limits.videos > 0;
  const totalMs = limits.maxTotalSeconds * 1000;
  const minMs = limits.minSeconds * 1000;
  const segments: Segment[] = clips.map((clip, index) => ({ ...clip, index, key: clip.preview, src: clip.preview }));
  if (sourceId && sourceUrl) {
    const known = source?.id === sourceId && Number.isFinite(source.seconds) ? source : undefined;
    segments.unshift({ index: -1, key: sourceId + ':' + videoResourceKey(sourceUrl), src: sourceUrl,
      seconds: known?.seconds ?? 0, trim: known?.trim });
  }
  const ready = adjustable ? segments.filter(item => item.seconds * 1000 >= minMs - PREVIEW_TOLERANCE_MS) : [];
  const active = ready.find(item => item.key === editing);
  const usedMs = ready.reduce((sum, item) => sum + durationMs(item), 0);
  const tolerance = ready.some(item => !item.trim) ? PREVIEW_TOLERANCE_MS : 0;
  const suggested = usedMs > totalMs + tolerance ? longest(ready)?.key : undefined;
  const signature = JSON.stringify([totalMs, ready.map(item => item.key)]);
  const uploadHint = adjustable
    ? count && ready.length === count ? '剩余 ' + Math.max(0, totalMs - usedMs) / 1000 + ' 秒' : '长视频可选段'
    : limits.maxSeconds >= 60 ? 'MP4 / MOV'
    : (limits.mov ? 'MP4 / MOV' : 'MP4') + ' · ' + (limits.minSeconds ? limits.minSeconds + '–' : '≤') + limits.maxSeconds + 's';

  const readSource = useCallback((video: HTMLVideoElement) => {
    if (!sourceId || video !== sourceVideo.current || video.dataset.sourceId !== sourceId) return;
    if (!video.error && video.readyState < 1) return;
    const next = video.error || !Number.isFinite(video.duration)
      ? { id: sourceId, seconds: 0, width: 0, height: 0 }
      : { id: sourceId, seconds: video.duration, width: video.videoWidth, height: video.videoHeight };
    const last = reported.current;
    if (last?.id === next.id && last.seconds === next.seconds && last.width === next.width && last.height === next.height) return;
    reported.current = next;
    onMetadata(next);
  }, [sourceId, onMetadata]);

  // The browser may finish (or fail) loading a server-rendered video before hydration.
  useEffect(() => {
    if (reported.current?.id !== sourceId) reported.current = undefined;
    if (sourceVideo.current) readSource(sourceVideo.current);
  }, [sourceId, sourceUrl, readSource]);

  // Prompt once for each set of originals. Cancelling must not reopen the same dialog.
  useEffect(() => {
    if (seen.current === signature || disabled) return;
    seen.current = signature;
    setEditing(suggested);
  }, [signature, suggested, disabled]);
  useEffect(() => () => reading.current?.abort(), []);

  async function receive(list: File[]) {
    if (disabled || reading.current || !list.length || input.current?.matches(':disabled')) return;
    if (list.length + count > limits.videos) {
      toast({ title: '当前设置最多支持 ' + limits.videos + ' 段视频', variant: 'destructive' });
      return;
    }
    if (list.reduce((bytes, file) => bytes + file.size, 0) +
        clips.reduce((bytes, item) => bytes + item.file.size, 0) > limits.maxBytes) {
      toast({ title: '本站素材合计上限为 ' + formatUploadLimit(limits.maxBytes), variant: 'destructive' });
      return;
    }
    const controller = new AbortController();
    reading.current = controller;
    onBusy(true);
    const items: Clip[] = [];
    try {
      for (const file of list) {
        if (controller.signal.aborted) break;
        items.push(await loadClip(file, limits, controller.signal));
      }
      if (!controller.signal.aborted && input.current && onAdd(items)) return;
    } catch (error) {
      if (!controller.signal.aborted) toast({ title: error instanceof Error ? error.message : '视频读取失败', variant: 'destructive' });
    } finally {
      reading.current = undefined;
      onBusy(false);
    }
    items.forEach(item => URL.revokeObjectURL(item.preview));
  }

  const others = ready.filter(item => item !== active);
  const otherMs = usedMs - (active ? durationMs(active) : 0);
  const available = totalMs - otherMs;
  // Several long originals can exhaust the budget before any one is trimmed.
  // Keep confirmed durations and split the rest among the untrimmed originals.
  const reserved = others.reduce((sum, item) => sum + (item.trim?.durationMs ?? 0), 0);
  const share = Math.floor((totalMs - reserved) / (1 + others.filter(item => !item.trim).length));
  const maxMs = Math.min(limits.maxSeconds * 1000, available >= minMs ? available : Math.max(minMs, share));

  function close() {
    const button = trigger.current;
    setEditing(undefined);
    requestAnimationFrame(() => button?.focus({ preventScroll: true }));
  }

  return (
    <div className="flex flex-wrap gap-2" onDragOver={e => e.preventDefault()} onDrop={e => {
      e.preventDefault();
      void receive(Array.from(e.dataTransfer.files));
    }}>
      <input type="file" className="hidden" ref={input} disabled={disabled} multiple={limits.videos > 1}
        accept={limits.mov ? 'video/mp4,video/quicktime' : 'video/mp4'}
        onChange={e => { void receive(Array.from(e.target.files || [])); e.target.value = ''; }} />
      {sourceId && !sourceUrl && <button type="button" className="h-[68px] w-[84px] rounded-lg border text-xs"
        onClick={onClearSource}>移除来源视频</button>}
      {segments.map(item => (
        <div className="relative" key={item.key}>
          <video className="h-[68px] w-[84px] rounded-lg border object-cover" muted playsInline preload="metadata"
            ref={item.index < 0 ? sourceVideo : undefined} data-source-id={item.index < 0 ? sourceId : undefined}
            src={item.src + (item.trim ? '#t=' + item.trim.startMs / 1000 : item.index < 0 ? '#t=0.08' : '')}
            onLoadedMetadata={item.index < 0 ? event => readSource(event.currentTarget) : undefined}
            onError={item.index < 0 ? event => readSource(event.currentTarget) : undefined} />
          <span className="absolute bottom-1 left-1 rounded bg-black/75 px-1 text-[10px] text-white">
            {label(item.index + offset)}{item.seconds > 0 && !limits.fps && !item.trim && ' · ' + clipSeconds(item).toFixed(1) + 's'}
          </span>
          {ready.includes(item) && <button type="button" ref={active === item ? trigger : undefined} onClick={() => setEditing(item.key)}
            aria-label={label(item.index + offset) + ' 选段'} aria-haspopup="dialog"
            className="absolute inset-0 rounded-lg focus-visible:ring-2 focus-visible:ring-foreground">
            <span className="absolute left-1 top-1 inline-flex items-center gap-1 rounded bg-black/75 px-1.5 py-1 text-[10px] text-white">
              <Scissors size={11} />{item.trim ? clipSeconds(item).toFixed(1) + 's' : '选段'}
            </span>
          </button>}
          <button type="button" aria-label={item.index < 0 ? '移除来源视频' : '移除参考视频'}
            onClick={item.index < 0 ? onClearSource : () => onRemove(item.index)}
            className="absolute -right-1 -top-1 grid h-6 w-6 place-items-center rounded-full border bg-card"><X size={13} /></button>
        </div>
      ))}
      {count < limits.videos && (
        <button type="button" className="flex h-[68px] w-[84px] flex-col items-center justify-center rounded-lg border-2 border-dashed border-border/70 text-foreground/60 hover:border-foreground/50"
          onClick={() => input.current?.click()}>
          {count ? <Plus size={18} /> : <Film size={18} />}
          <span className="mt-1 text-[10px]">{limits.edit ? '参考视频 · 编辑' : '参考视频'}</span>
          <span className="text-[9px]">{uploadHint}</span>
        </button>
      )}
      {active && <VideoTrimDialog key={active.key + ':' + maxMs} src={active.src} label={label(active.index + offset)}
        seconds={active.seconds} trim={active.trim} minMs={minMs} maxMs={maxMs} totalMs={totalMs} otherMs={otherMs}
        onCancel={close} onConfirm={trim => {
          onTrim(active.index, trim);
          const afterMs = otherMs + (trim?.durationMs ?? Math.round(active.seconds * 1000));
          const next = longest(others);
          if (next && afterMs > totalMs + PREVIEW_TOLERANCE_MS) setEditing(next.key);
          else close();
        }} />}
    </div>
  );
}
