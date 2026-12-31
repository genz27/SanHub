'use client';

import { useRef, useState } from 'react';
import { AudioLines, Pause, Play, Plus, X } from 'lucide-react';
import { H3_MAX_AUDIO_BYTES, H3_MAX_AUDIO_SECONDS, H3_MAX_AUDIOS } from '@/lib/minimax-limits';
import { MAX_AUDIO_UPLOADS, MAX_VIDEO_INPUT_BYTES } from '@/lib/video-references';
import { toast } from '@/components/ui/toaster';
import type { Clip } from './reference-video-input';

const audioTypes = ['audio/mpeg', 'audio/mp3', 'audio/x-mp3', 'audio/wav', 'audio/x-wav', 'audio/wave', 'audio/vnd.wave'];

async function readAudio(file: File, h3: boolean): Promise<Clip> {
  if (!file.size || !audioTypes.includes(file.type) || file.size > (h3 ? H3_MAX_AUDIO_BYTES : MAX_VIDEO_INPUT_BYTES)) {
    throw new Error(h3 ? '请使用不超过 15 MiB 的 MP3 或 WAV 音频' : '请使用不超过 100 MB 的 MP3 或 WAV 音频');
  }
  const preview = URL.createObjectURL(file);
  const audio = document.createElement('audio');
  audio.preload = 'metadata';
  let timer: number | undefined;
  try {
    const seconds = await new Promise<number>((resolve, reject) => {
      const fail = () => reject(new Error('无法读取音频时长，请检查文件格式'));
      timer = window.setTimeout(fail, 10000);
      audio.onloadedmetadata = () => resolve(audio.duration);
      audio.onerror = fail;
      audio.src = preview;
    });
    if (!Number.isFinite(seconds) || seconds <= 0) throw new Error('无法读取音频时长，请检查文件格式');
    if (h3 && (seconds < 2 || seconds > H3_MAX_AUDIO_SECONDS)) {
      throw new Error('参考音频每段须为 2–15 秒');
    }
    return { file, preview, seconds };
  } catch (error) {
    URL.revokeObjectURL(preview);
    throw error;
  } finally {
    window.clearTimeout(timer);
    audio.onloadedmetadata = audio.onerror = null;
    audio.removeAttribute('src');
    audio.load();
  }
}

export function ReferenceAudioInput({ items, onAdd, onRemove, onBusy, h3 }: {
  h3: boolean;
  items: Clip[]; onAdd: (items: Clip[]) => boolean;
  onRemove: (index: number) => void; onBusy: (value: boolean) => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  const busy = useRef(false);
  const [playing, setPlaying] = useState('');
  const maxAudios = h3 ? H3_MAX_AUDIOS : MAX_AUDIO_UPLOADS;
  async function receive(files: File[]) {
    if (busy.current || !files.length || input.current?.matches(':disabled')) return;
    if (files.length + items.length > maxAudios) {
      toast({ title: '最多添加 ' + maxAudios + ' 段参考音频', variant: 'destructive' });
      return;
    }
    busy.current = true;
    onBusy(true);
    const pending: Clip[] = [];
    try {
      for (const file of files) pending.push(await readAudio(file, h3));
      if (input.current && onAdd([...items, ...pending])) return;
    } catch (error) {
      toast({ title: error instanceof Error ? error.message : '音频读取失败', variant: 'destructive' });
    } finally {
      busy.current = false;
      onBusy(false);
    }
    pending.forEach(item => URL.revokeObjectURL(item.preview));
  }

  return (
    <div className="flex flex-wrap gap-2" onDragOver={e => e.preventDefault()} onDrop={e => {
      e.preventDefault();
      void receive(Array.from(e.dataTransfer.files));
    }}>
      <input type="file" className="hidden" ref={input} multiple accept={audioTypes.join(',')}
        onChange={e => { void receive(Array.from(e.target.files || [])); e.target.value = ''; }} />
      {playing && items.some(item => item.preview === playing) && (
        <audio src={playing} autoPlay onEnded={() => setPlaying('')} onError={() => setPlaying('')} />
      )}
      {items.map((item, i) => (
        <div key={item.preview} className="relative">
          <button type="button" title={item.file.name} aria-label={(playing === item.preview ? '停止' : '试听') + '参考音频 ' + (i + 1)}
            onClick={() => setPlaying(playing === item.preview ? '' : item.preview)}
            className="flex h-[68px] w-[84px] flex-col items-center justify-center gap-1 rounded-lg border bg-card/50 text-[10px] hover:border-foreground/50">
            {playing === item.preview ? <Pause size={18} /> : <Play size={18} />}
            音频 {i + 1} · {item.seconds.toFixed(1)}s
          </button>
          <button type="button" aria-label={'移除参考音频 ' + (i + 1)} onClick={() => onRemove(i)}
            className="absolute -right-1 -top-1 grid h-6 w-6 place-items-center rounded-full border bg-card"><X size={13} /></button>
        </div>
      ))}
      {items.length < maxAudios && (
        <button type="button" onClick={() => input.current?.click()}
          className="flex h-[68px] w-[84px] flex-col items-center justify-center rounded-lg border-2 border-dashed border-border/70 text-foreground/60 hover:border-foreground/50">
          {items.length ? <Plus size={18} /> : <AudioLines size={18} />}
          <span className="mt-1 text-[10px]">参考音频</span>
          <span className="text-[9px]">MP3 / WAV{h3 && ' · 2–15s'}</span>
        </button>
      )}
    </div>
  );
}
