'use client';

import { useEffect, useState } from 'react';
import { Pause, Play, Scissors } from 'lucide-react';
import { Modal } from '@/components/ui/modal';
import { useVideoSource } from '@/components/ui/video-playback';
import { PREVIEW_TOLERANCE_MS, type VideoTrim } from '@/lib/video-trim';

type TrimDialogProps = {
  src: string;
  label: string;
  seconds: number;
  trim?: VideoTrim;
  minMs: number;
  maxMs: number;
  totalMs: number;
  otherMs: number;
  onCancel: () => void;
  onConfirm: (trim?: VideoTrim) => void;
};

function TimeControl({ label, ms, min, max, onChange }: {
  label: string; ms: number; min: number; max: number; onChange: (ms: number) => void;
}) {
  const [draft, setDraft] = useState<string>();
  const clamp = (value: number) => Math.max(min, Math.min(max, Math.round(value * 1000)));
  return (
    <div className="space-y-1">
      <label className="flex items-center justify-between gap-2 text-sm">
        {label}
        <span className="inline-flex items-center gap-1.5 text-xs text-muted-foreground">
          <input type="number" inputMode="decimal" step="0.001" min={min / 1000} max={max / 1000}
            value={draft ?? ms / 1000} disabled={max === min} aria-label={label + '（秒）'}
            className="h-9 w-24 rounded-md border bg-background px-2 text-right font-mono text-foreground"
            onFocus={event => event.currentTarget.select()}
            onChange={event => {
              const { value, valueAsNumber } = event.currentTarget;
              setDraft(value);
              if (Number.isFinite(valueAsNumber)) onChange(clamp(valueAsNumber));
            }}
            onKeyDown={event => { if (event.key === 'Enter') event.currentTarget.blur(); }}
            onBlur={() => setDraft(undefined)} />
          秒
        </span>
      </label>
      <input type="range" min={min} max={max} step={1} value={ms} disabled={max === min}
        aria-label={label} aria-valuetext={ms / 1000 + ' 秒'} className="block h-6 w-full cursor-pointer accent-foreground disabled:opacity-40"
        onChange={event => onChange(event.currentTarget.valueAsNumber)} />
    </div>
  );
}

export function VideoTrimDialog({ src, label, seconds, trim, minMs, maxMs, totalMs, otherMs, onCancel, onConfirm }: TrimDialogProps) {
  const { current: player, attach, source, renew } = useVideoSource(src, true);
  const [playing, setPlaying] = useState(false);
  const [failed, setFailed] = useState(false);
  const original = Math.max(minMs, Math.round(seconds * 1000));
  const maximum = Math.min(original, maxMs);
  const [duration, setDuration] = useState(() => Math.max(minMs, Math.min(maximum, trim?.durationMs ?? maximum)));
  const [start, setStart] = useState(() => Math.min(trim?.startMs ?? 0, original - duration));
  const end = start + duration;
  const remaining = totalMs - otherMs - duration;
  const over = remaining < -PREVIEW_TOLERANCE_MS;

  // Stop at the selected boundary, even when timeupdate events arrive several frames apart.
  useEffect(() => {
    const video = player.current;
    if (!video || !playing) return;
    let request: number;
    const watch = () => {
      if (video.paused) return;
      if (video.currentTime * 1000 >= end) video.pause();
      else request = requestAnimationFrame(watch);
    };
    const stop = () => video.pause();
    watch();
    document.addEventListener('visibilitychange', stop);
    return () => {
      cancelAnimationFrame(request);
      document.removeEventListener('visibilitychange', stop);
    };
  }, [playing, end, player]);

  function seek(ms: number) {
    const video = player.current;
    if (!video) return;
    video.pause();
    if (video.readyState) video.currentTime = ms / 1000;
  }

  function play(video: HTMLVideoElement) {
    video.muted = true;
    void video.play().catch(error => {
      if (video === player.current && error.name !== 'AbortError') setFailed(true);
    });
  }

  function preview() {
    const video = player.current;
    if (!video) return;
    if (!video.paused) return video.pause();
    video.currentTime = start / 1000;
    play(video);
  }

  return (
    <Modal open size="md" title="选择视频片段" icon={<Scissors size={17} />} onClose={onCancel}>
      <div className="space-y-3 text-sm">
        <div className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
          <span>{label} · 原片 {original / 1000} 秒</span>
          <span>合计上限 {totalMs / 1000} 秒</span>
        </div>
        <div className="relative flex h-[clamp(6rem,calc(100dvh-30rem),15rem)] items-center justify-center overflow-hidden rounded-xl bg-black">
          <video ref={attach} src={source.url} muted playsInline preload="metadata" disablePictureInPicture
            className="h-full w-full object-contain" aria-label="选段预览"
            onLoadedMetadata={({ currentTarget }) => {
              setFailed(false);
              const inside = source.position * 1000 >= start && source.position * 1000 < end;
              currentTarget.currentTime = inside ? source.position : start / 1000;
              if (source.resume && inside && !document.hidden) play(currentTarget);
            }}
            onPlay={() => setPlaying(true)}
            onPause={({ currentTarget }) => {
              setPlaying(false);
              if (currentTarget.paused) renew(currentTarget);
            }}
            onError={({ currentTarget }) => { if (!renew(currentTarget)) setFailed(true); }} />
          {failed && <p role="status" className="absolute p-3 text-center text-xs text-white/70">无法预览视频，仍可按时间选段</p>}
          <div className="absolute inset-x-0 bottom-0 h-1 bg-white/25">
            <div className="h-full bg-white" style={{ marginLeft: start / original * 100 + '%', width: duration / original * 100 + '%' }} />
          </div>
        </div>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <button type="button" onClick={preview} disabled={failed}
            className="inline-flex h-9 items-center gap-1.5 rounded-lg border px-3 text-xs hover:bg-muted disabled:opacity-50">
            {playing ? <Pause size={14} /> : <Play size={14} />}{playing ? '暂停' : '静音预览'}
          </button>
          <span className="font-mono text-xs tabular-nums">{start / 1000}s – {end / 1000}s</span>
        </div>
        <TimeControl label="开始时间" min={0} max={original - minMs} ms={start}
          onChange={value => {
            setStart(value);
            setDuration(Math.min(duration, original - value));
            seek(value);
          }} />
        <TimeControl label="片段时长" min={minMs} max={maximum} ms={duration}
          onChange={value => {
            const nextStart = Math.min(start, original - value);
            setStart(nextStart);
            setDuration(value);
            seek(nextStart + value - 1);
          }} />
        <p role="status" className={over ? 'text-xs text-amber-300' : 'text-xs text-muted-foreground'}>
          {over ? '其他视频还需缩短 ' + -remaining / 1000 + ' 秒，确认后继续选段'
            : '本段可选 ' + minMs / 1000 + '–' + maximum / 1000 + ' 秒，选段后剩余 ' + Math.max(0, remaining) / 1000 + ' 秒'}
        </p>
        <div className="flex flex-wrap items-center justify-end gap-2 border-t pt-3 text-sm">
          {original <= maximum && <button type="button" className="mr-auto h-10 text-xs text-muted-foreground hover:text-foreground"
            onClick={() => { setStart(0); setDuration(original); seek(0); }}>恢复整段</button>}
          <button type="button" onClick={onCancel} className="h-10 rounded-lg border px-3 hover:bg-muted">取消</button>
          <button type="button" className="h-10 rounded-lg bg-foreground px-4 font-medium text-background hover:opacity-90"
            onClick={() => onConfirm(start === 0 && duration === original ? undefined : { startMs: start, durationMs: duration })}>
            {over ? '确认并继续' : '确认选段'}
          </button>
        </div>
      </div>
    </Modal>
  );
}
