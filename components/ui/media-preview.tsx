'use client';
/* eslint-disable @next/next/no-img-element */

import { memo, useState } from 'react';
import { ImageOff } from 'lucide-react';
import { GalleryVideo } from './video-playback';
import type { Generation } from '@/types';

interface PreviewProps {
  item: Generation;
  title: string;
  play: boolean;
  onStop: () => void;
  onRatio?: (value: number) => void;
}

export const MediaPreview = memo(function MediaPreview({ item, title, play, onStop, onRatio }: PreviewProps) {
  const [original, setOriginal] = useState(false);
  const [failed, setFailed] = useState(false);
  const video = item.type.includes('video');
  const thumbnail = !original && item.params.previewUrl;
  const style = 'absolute inset-0 h-full w-full object-cover';
  if (failed) return <span className="absolute inset-0 grid place-items-center text-muted-foreground">
    <ImageOff size={18} aria-label="预览不可用" />
  </span>;

  return <>
    {(!video || thumbnail) && (
      <img src={thumbnail || item.resultUrl} alt={title} className={style}
        loading="lazy" decoding="async" draggable={false}
        onLoad={({ currentTarget: img }) => {
          if (img.naturalHeight) onRatio?.(img.naturalWidth / img.naturalHeight);
        }}
        onError={() => thumbnail ? setOriginal(true) : setFailed(true)} />
    )}
    {video && (play || !thumbnail) && (
      <GalleryVideo mode="preview" src={item.resultUrl} poster={thumbnail || undefined} className={style}
        label={title} playing={play} onStop={onStop} onRatio={onRatio}
        onError={() => {
          onStop();
          if (!thumbnail) setFailed(true);
        }} />
    )}
  </>;
});

export function DetailImage({ item, className, title }: Pick<PreviewProps, 'item' | 'title'> & { className: string }) {
  const [loaded, setLoaded] = useState('');
  const [failed, setFailed] = useState('');
  const pending = !!item.params.previewUrl && loaded !== item.resultUrl;
  return (
    <div className="relative grid h-full w-full min-h-0 min-w-0 place-items-center">
      {pending && <img src={item.params.previewUrl} alt="" aria-hidden="true"
        className={className + ' absolute inset-0 m-auto'} decoding="async" />}
      <img src={item.resultUrl} alt={title} decoding="async"
        className={className + ' absolute inset-0 m-auto' + (pending ? ' opacity-0' : '')}
        onLoad={() => setLoaded(item.resultUrl)} onError={() => setFailed(item.resultUrl)} />
      {failed === item.resultUrl && <span role="status" className="absolute bottom-2 rounded-lg bg-background/90 px-3 py-2 text-xs">
        原图暂时无法加载
      </span>}
    </div>
  );
}
