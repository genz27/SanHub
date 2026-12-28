'use client';
/* eslint-disable @next/next/no-img-element */

import { Download, ExternalLink } from 'lucide-react';
import { toast } from '@/components/ui/toaster';
import { GalleryVideo } from '@/components/ui/video-playback';
import { generationReferenceImageUrls, stableMediaPath } from '@/lib/generation-reference';
import type { Generation } from '@/types';

export function GenerationReferenceImages({
  generation,
}: {
  generation: Pick<Generation, 'id'> & { params?: Generation['params'] };
}) {
  const urls = generationReferenceImageUrls(generation);
  const { sourceVideoUrl, sourceVideoGenerationId, mediaExpiresAt } = generation.params ?? {};
  const video = sourceVideoUrl || (!mediaExpiresAt && sourceVideoGenerationId && stableMediaPath(sourceVideoGenerationId));
  if (urls.length === 0 && !video) return null;

  const handleDownload = async (url: string, filename: string, attachment?: string) => {
    try {
      const { downloadAsset } = await import('@/lib/download');
      await downloadAsset(url, `sanhub-${generation.id}-${filename}`, attachment);
    } catch {
      toast({
        title: '下载失败',
        description: '参考素材无法下载，请稍后重试',
        variant: 'destructive',
      });
    }
  };

  return (
    <div className="space-y-2">
      {urls.length > 0 && <p className="text-xs font-medium text-foreground/40">
        {generation.params?.kind === 'region-edit' || generation.params?.sourceGenerationId
          ? `原图 / 参考图 · ${urls.length}`
          : `参考图 · ${urls.length}`}
      </p>}
      {urls.length > 0 && <div className="grid grid-cols-2 gap-2">
        {urls.map((url, index) => (
          <div
            key={`${generation.id}-ref-${index}`}
            className="overflow-hidden rounded-xl border border-border/70 bg-card/40"
          >
            <a
              href={url}
              target="_blank"
              rel="noreferrer"
              className="block aspect-square bg-background/40"
              title={`打开参考图 ${index + 1}`}
            >
              <img
                loading="lazy"
                referrerPolicy="no-referrer"
                src={url}
                alt={`参考图 ${index + 1}`}
                className="h-full w-full object-cover"
                decoding="async"
              />
            </a>
            <button
              type="button"
              onClick={() => void handleDownload(url, `ref-${index + 1}.png`)}
              className="flex h-8 w-full items-center justify-center gap-1.5 border-t border-border/70 text-[11px] text-foreground/70 hover:bg-card hover:text-foreground"
            >
              <Download className="h-3 w-3" />
              下载
            </button>
          </div>
        ))}
      </div>}
      {video && <>
        <p className="text-xs font-medium text-foreground/40">来源视频</p>
        <div className="overflow-hidden rounded-xl border border-border/70 bg-card/40">
          <GalleryVideo mode="detail" label="来源视频" src={video} className="max-h-56 w-full object-contain" />
          <div className="flex items-center border-t border-border/70 text-[11px] text-foreground/70">
            <a href={video} target="_blank" rel="noreferrer" title="打开来源视频"
              className="flex h-8 flex-1 items-center justify-center gap-1.5 hover:bg-card hover:text-foreground">
              <ExternalLink className="h-3 w-3" />打开
            </a>
            <button type="button" onClick={() => void handleDownload(video, 'source.mp4', generation.params?.sourceVideoDownloadUrl)}
              className="flex h-8 flex-1 items-center justify-center gap-1.5 hover:bg-card hover:text-foreground">
              <Download className="h-3 w-3" />下载
            </button>
          </div>
        </div>
      </>}
    </div>
  );
}
