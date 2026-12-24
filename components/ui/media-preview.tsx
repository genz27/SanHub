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
      <GalleryVideo mode="preview" src={item.resultUrl + '#t=0.08'} className={style}
        label={title} playing={play} onStop={onStop} onRatio={onRatio}
        onError={() => {
          onStop();
          if (!thumbnail) setFailed(true);
        }} />
    )}
  </>;
});
