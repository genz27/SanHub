'use client';
/* eslint-disable @next/next/no-img-element */

import { memo, useState } from 'react';
import { ImageOff } from 'lucide-react';
import type { Generation } from '@/types';

interface PreviewProps {
  item: Generation;
  title: string;
  play?: boolean;
  onRatio?: (value: number) => void;
}

export const MediaPreview = memo(function MediaPreview({ item, title, play, onRatio }: PreviewProps) {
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
      <video src={item.resultUrl + '#t=0.08'} className={style}
        muted playsInline loop preload="metadata" aria-label={title}
        ref={node => {
          if (!node) return;
          if (play) void node.play().catch(() => {});
          else if (!node.paused) node.pause();
        }}
        onLoadedMetadata={({ currentTarget: clip }) => {
          if (clip.videoHeight) onRatio?.(clip.videoWidth / clip.videoHeight);
        }}
        onError={() => { if (!thumbnail) setFailed(true); }} />
    )}
  </>;
});
