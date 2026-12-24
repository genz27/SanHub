'use client';

import { useRef } from 'react';
import { Film, Plus, X } from 'lucide-react';
import { formatUploadLimit, videoSizeError, type VideoLimits } from '@/lib/video-references';
import { toast } from '@/components/ui/toaster';

export type Clip = { file: File; preview: string; seconds: number };

async function loadClip(file: File, limits: VideoLimits): Promise<Clip> {
  if (limits.maxVideoBytes && file.size > limits.maxVideoBytes) {
    throw new Error('每段参考视频不能超过 ' + formatUploadLimit(limits.maxVideoBytes));
  }
  if (file.size > limits.maxBytes || (file.type !== 'video/mp4' && !(limits.mov && file.type === 'video/quicktime'))) {
    throw new Error('请检查视频格式和大小');
  }
  const preview = URL.createObjectURL(file);
  const video = document.createElement('video');
  video.preload = 'metadata';
  try {
    const seconds = await new Promise<number>((resolve, reject) => {
      const fail = () => reject(new Error('无法读取视频时长'));
      const timer = window.setTimeout(fail, 10000);
      video.onloadedmetadata = () => { clearTimeout(timer); resolve(video.duration); };
      video.onerror = () => { clearTimeout(timer); fail(); };
      video.src = preview;
    });
    if (!Number.isFinite(seconds) || seconds <= 0 || seconds < limits.minSeconds || seconds > limits.maxSeconds) {
      throw new Error('视频时长应为 ' + (limits.minSeconds ? limits.minSeconds + '–' : '≤ ') + limits.maxSeconds + ' 秒');
    }
    const sizeError = videoSizeError(limits, video.videoWidth, video.videoHeight);
    if (sizeError) throw new Error(sizeError);
    return { file, preview, seconds };
  } catch (error) {
    URL.revokeObjectURL(preview);
    throw error;
  } finally {
    video.onloadedmetadata = video.onerror = null;
    video.removeAttribute('src');
    video.load();
  }
}

export type ClipMetadata = { id: string; seconds: number; width: number; height: number };

export function ReferenceVideoInput({ clips, limits, onAdd, onRemove, onBusy, sourceId, onMetadata, onClearSource }: {
  sourceId: string | null; onMetadata: (value: ClipMetadata) => void; onClearSource: () => void;
  clips: Clip[]; limits: VideoLimits; onAdd: (items: Clip[]) => boolean;
  onRemove: (index: number) => void; onBusy: (value: boolean) => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  const busy = useRef(false);
  const offset = Number(!!sourceId);
  const count = clips.length + offset;
  const label = (index: number) => limits.fps ? '@Video' + (index + 1) : '视频 ' + (index + 1);
  async function receive(list: File[]) {
    if (busy.current || !list.length) return;
    if (list.length + count > limits.videos) {
      toast({ title: '当前设置最多支持 ' + limits.videos + ' 段视频', variant: 'destructive' });
      return;
    }
    if (list.reduce((bytes, file) => bytes + file.size, 0) +
        clips.reduce((bytes, item) => bytes + item.file.size, 0) > limits.maxBytes) {
      toast({ title: '本站素材合计上限为 ' + formatUploadLimit(limits.maxBytes), variant: 'destructive' });
      return;
    }
    busy.current = true;
    onBusy(true);
    const items: Clip[] = [];
    try {
      for (const file of list) items.push(await loadClip(file, limits));
      if (input.current && onAdd(items)) return;
    } catch (error) {
      toast({ title: error instanceof Error ? error.message : '视频读取失败', variant: 'destructive' });
    } finally {
      busy.current = false;
      onBusy(false);
    }
    items.forEach(item => URL.revokeObjectURL(item.preview));
  }
  return (
    <div className="flex flex-wrap gap-2" onDragOver={e => e.preventDefault()} onDrop={e => {
      e.preventDefault();
      if (!input.current?.matches(':disabled')) void receive(Array.from(e.dataTransfer.files));
    }}>
      <input type="file" className="hidden" ref={input} multiple={limits.videos > 1}
        accept={limits.mov ? 'video/mp4,video/quicktime' : 'video/mp4'}
        onChange={e => { void receive(Array.from(e.target.files || [])); e.target.value = ''; }} />
      {sourceId && (
        <div className="relative" key={sourceId}>
          <video className="h-[68px] w-[84px] rounded-lg border object-cover" muted playsInline preload="metadata"
            src={'/api/media/' + encodeURIComponent(sourceId) + '#t=0.08'}
            onLoadedMetadata={({ currentTarget }) => onMetadata({
              id: sourceId, seconds: currentTarget.duration, width: currentTarget.videoWidth, height: currentTarget.videoHeight,
            })}
            onError={() => onMetadata({ id: sourceId, seconds: 0, width: 0, height: 0 })} />
          <span className="absolute bottom-1 left-1 rounded bg-black/75 px-1 text-[10px] text-white">{label(0)}</span>
          <button type="button" aria-label="移除来源视频" onClick={onClearSource}
            className="absolute -right-1 -top-1 grid h-6 w-6 place-items-center rounded-full border bg-card"><X size={13} /></button>
        </div>
      )}
      {clips.map((clip, index) => (
        <div className="relative" key={clip.preview}>
          <video className="h-[68px] w-[84px] rounded-lg border object-cover" muted playsInline preload="metadata" src={clip.preview} />
          <span className="absolute bottom-1 left-1 rounded bg-black/75 px-1 text-[10px]">{label(index + offset)}{!limits.fps && ' · ' + clip.seconds.toFixed(1) + 's'}</span>
          <button type="button" aria-label="移除参考视频" onClick={() => onRemove(index)}
            className="absolute -right-1 -top-1 grid h-6 w-6 place-items-center rounded-full border bg-card"><X size={13} /></button>
        </div>
      ))}
      {count < limits.videos && (
        <button type="button" className="flex h-[68px] w-[84px] flex-col items-center justify-center rounded-lg border-2 border-dashed border-border/70 text-foreground/60 hover:border-foreground/50"
          onClick={() => input.current?.click()}>
          {count ? <Plus size={18} /> : <Film size={18} />}
          <span className="mt-1 text-[10px]">{limits.edit ? '参考视频 · 编辑' : '参考视频'}</span>
          <span className="text-[9px]">{limits.maxSeconds >= 60 ? 'MP4 / MOV' : (limits.mov ? 'MP4 / MOV' : 'MP4') + ' · ' + (limits.minSeconds ? limits.minSeconds + '–' : '≤') + limits.maxSeconds + 's'}</span>
        </button>
      )}
    </div>
  );
}
