'use client';

import Link from 'next/link';
import { ImagePlus, Video } from 'lucide-react';
import { generationReferenceImageUrls, isImageGenerationType, isVideoGenerationType } from '@/lib/generation-reference';
import type { Generation } from '@/types';

export function referenceAction(generation: Generation) {
  if (generation.status !== 'completed' || !generation.resultUrl || !generation.id) return null;
  if (isVideoGenerationType(generation.type)) {
    return { target: 'video', label: '用作参考视频', parameter: 'referenceVideoId', Icon: Video } as const;
  }
  if (isImageGenerationType(generation.type)) {
    return { target: 'image', label: '用作参考图', parameter: 'referenceId', Icon: ImagePlus } as const;
  }
  return null;
}

export function HistoryReferenceLink({ generation, compact = false }: { generation: Generation; compact?: boolean }) {
  const action = referenceAction(generation);
  if (!action) return null;
  const { target, parameter, label, Icon } = action;
  const query = new URLSearchParams({ mode: target, [parameter]: generation.id });
  return (
    <Link
      href={`/create?${query}`}
      prefetch={false}
      className={`inline-flex items-center justify-center gap-1.5 whitespace-nowrap border border-white/15 bg-white/5 font-medium text-foreground/90 transition-colors hover:border-white/30 hover:bg-white/10 focus-visible:ring-2 focus-visible:ring-white/50 ${
        compact ? 'rounded-lg px-2 py-1.5 text-[11px] sm:px-3' : 'rounded-xl px-3 py-2 text-sm'
      }`}
    >
      <Icon aria-hidden className={compact ? 'hidden h-3 w-3 sm:block' : 'h-4 w-4'} />
      {label}
    </Link>
  );
}

export function ReferenceCounts({ generation }: { generation: Generation }) {
  const { imageCount, videoCount } = generation.params ?? {};
  const counts = [
    imageCount && imageCount > generationReferenceImageUrls(generation).length ? `参考图共 ${imageCount} 张` : '',
    videoCount && videoCount > 0 ? `参考视频 ${videoCount} 段` : '',
  ].filter(Boolean);
  return counts.length ? <span className="text-xs text-foreground/60">{counts.join(' · ')}</span> : null;
}
