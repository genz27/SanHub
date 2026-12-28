'use client';
/* eslint-disable @next/next/no-img-element */

import { useEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import {
  AlertCircle,
  Copy,
  Download,
  ExternalLink,
  Loader2,
  Pencil,
  Trash2,
  X,
} from 'lucide-react';
import type { Generation } from '@/types';
import { downloadAsset } from '@/lib/download';
import { stableMediaPath } from '@/lib/generation-reference';
import { formatDate } from '@/lib/utils';
import { toast } from '@/components/ui/toaster';
import { DetailImage } from '@/components/ui/media-preview';
import { GalleryVideo } from '@/components/ui/video-playback';
import { ExtractPromptButton } from './prompt-tools';
import { displayPromptTitle, isRegionEditPrompt } from '@/lib/region-edit-document';
import { GenerationReferenceImages } from '@/components/generator/generation-reference-images';
import { referenceAction, ReferenceCounts } from '@/components/history/reuse-reference';

type FailedTask = {
  id: string;
  status: 'pending' | 'processing' | 'completed' | 'failed' | 'cancelled';
  createdAt: number;
  errorMessage?: string;
  prompt?: string;
  model?: string;
};

function openAssetInNewTab(url: string) {
  if (!url) {
    toast({
      title: '打开失败',
      description: '文件地址不存在',
      variant: 'destructive',
    });
    return;
  }

  const link = document.createElement('a');
  link.href = url;
  link.target = '_blank';
  link.rel = 'noopener noreferrer';
  document.body.appendChild(link);
  link.click();
  link.remove();
}

function isVideoGeneration(gen: Generation) {
  return gen.type.includes('video');
}

async function copyText(text: string, title: string) {
  try {
    await navigator.clipboard.writeText(text);
    toast({ title });
  } catch {
    toast({ title: '复制失败，请手动复制', variant: 'destructive' });
  }
}

export function ResultGalleryLightbox({
  selected,
  selectedFailedTask,
  busyGenerationId,
  onCloseSelected,
  onCloseFailed,
  onReuseGeneration,
  onEditGeneration,
  hasRegionDraft = false,
  onRemoveGeneration,
}: {
  selected: Generation | null;
  selectedFailedTask: FailedTask | null;
  busyGenerationId: string | null;
  onCloseSelected: () => void;
  onCloseFailed: () => void;
  onReuseGeneration?: (generation: Generation, target: 'image' | 'video') => void;
  onEditGeneration?: (generation: Generation) => void;
  hasRegionDraft?: boolean;
  onRemoveGeneration?: (generation: Generation) => void;
}) {
  const close = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    const previous = document.activeElement;
    const overflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    close.current?.focus({ preventScroll: true });
    return () => {
      document.body.style.overflow = overflow;
      if (previous instanceof HTMLElement) previous.focus({ preventScroll: true });
    };
  }, []);
  if ((!selected && !selectedFailedTask) || typeof document === 'undefined') return null;
  const reuse = selected && onReuseGeneration ? referenceAction(selected) : null;
  const stableUrl = selected?.resultUrl ? new URL(stableMediaPath(selected.id), window.location.origin).href : '';
  const permalink = selected?.params.permalink;

  return createPortal(
    <>
      {selected && (
        <div
          className="fixed inset-0 z-[100] bg-background/95 p-3 md:p-6"
          onClick={onCloseSelected}
          role="dialog"
          aria-modal="true"
          aria-labelledby="generation-lightbox-title"
        >
          <div
            className="mx-auto flex h-full max-h-[calc(100dvh-1.5rem)] w-full max-w-6xl flex-col overflow-hidden rounded-2xl border border-border/70 bg-card/95 shadow-2xl md:max-h-[calc(100dvh-3rem)] md:flex-row"
            onClick={(event) => event.stopPropagation()}
          >
            <div className="flex min-h-0 min-w-0 flex-1 flex-col">
              <div className="flex shrink-0 items-start justify-between gap-3 border-b border-border/70 px-4 py-3 md:px-5">
                <div className="min-w-0">
                  <h2
                    id="generation-lightbox-title"
                    className="truncate text-sm font-medium text-foreground md:text-base"
                  >
                    {displayPromptTitle(selected.prompt)}
                  </h2>
                  <p className="mt-1 text-xs text-foreground/40">
                    {formatDate(selected.createdAt)} · 消耗 {selected.cost} 积分
                  </p>
                </div>
                <button
                  ref={close}
                  aria-label="关闭预览"
                  onClick={onCloseSelected}
                  className="shrink-0 rounded-xl border border-border/70 bg-card/70 p-2 text-foreground/60 transition-colors hover:bg-card/90 hover:text-foreground"
                  title="关闭"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>

              <div className="flex flex-1 min-h-0 items-center justify-center bg-background/40 p-3 md:p-6">
                {isVideoGeneration(selected) ? (
                  <GalleryVideo
                    poster={selected.params.previewUrl}
                    src={selected.resultUrl}
                    className="max-h-full max-w-full rounded-xl border border-border/70 object-contain"
                    mode="detail"
                  />
                ) : (
                  <DetailImage
                    item={selected}
                    title={displayPromptTitle(selected.prompt)}
                    className="max-h-full max-w-full rounded-xl border border-border/70 object-contain"
                  />
                )}
              </div>
            </div>

            <aside className="flex min-h-0 max-h-[45%] w-full shrink-0 flex-col md:max-h-none border-t border-border/70 md:max-w-[380px] md:border-l md:border-t-0">
              <div className="flex-1 min-h-0 space-y-4 overflow-y-auto p-4 md:p-5">
                <div className="space-y-3">
                  {onEditGeneration && !isVideoGeneration(selected) && (
                    <button
                      type="button"
                      onClick={() => onEditGeneration(selected)}
                      className="flex w-full items-center gap-2.5 rounded-xl border border-sky-500/30 bg-sky-500/10 px-3 py-2.5 text-left transition-colors hover:bg-sky-500/16"
                    >
                      <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-sky-500/20 text-sky-300">
                        <Pencil className="h-4 w-4" />
                      </span>
                      <span className="min-w-0">
                        <span className="block text-sm font-medium text-foreground">
                          {hasRegionDraft ? '继续编辑' : '区域编辑'}
                        </span>
                        <span className="block text-[11px] text-muted-foreground">
                          {hasRegionDraft
                            ? '带回上次的框和说明'
                            : '框选、画圈或选中后局部修改'}
                        </span>
                      </span>
                    </button>
                  )}
                  {reuse && onReuseGeneration && (
                    <button type="button" onClick={() => onReuseGeneration(selected, reuse.target)}
                      disabled={busyGenerationId === selected.id}
                      className="flex h-10 w-full items-center justify-center gap-2 rounded-xl border bg-white/5 text-sm hover:bg-white/10 disabled:cursor-not-allowed disabled:opacity-50">
                      <reuse.Icon aria-hidden className="h-4 w-4" />{reuse.label}
                    </button>
                  )}
                  <div className="flex flex-wrap gap-2">
                    {selected.resultUrl && <ExtractPromptButton
                      source={{ url: selected.resultUrl, kind: isVideoGeneration(selected) ? 'video' : 'image' }}
                      onApply={onCloseSelected} />}
                    <button
                      disabled={!selected.resultUrl}
                      onClick={() => openAssetInNewTab(selected.resultUrl)}
                      className="inline-flex h-10 min-w-16 flex-1 items-center justify-center gap-2 rounded-xl bg-foreground text-sm font-medium text-background transition-opacity hover:opacity-90 disabled:opacity-50"
                    >
                      <ExternalLink className="h-4 w-4" />
                      打开
                    </button>
                    <button
                      type="button"
                      disabled={!selected.resultUrl}
                      onClick={() => void downloadAsset(selected.resultUrl,
                        'sanhub-' + selected.id + (isVideoGeneration(selected) ? '.mp4' : '.png'), selected.params.downloadUrl)
                        .catch(() => toast({ title: '下载失败，请稍后重试', variant: 'destructive' }))}
                      className="inline-flex h-10 min-w-16 flex-1 items-center justify-center gap-2 rounded-xl border text-sm hover:bg-white/10 disabled:opacity-50"
                    >
                      <Download className="h-4 w-4" />
                      下载
                    </button>
                    {onRemoveGeneration && (
                      <button
                        onClick={() => onRemoveGeneration(selected)}
                        disabled={busyGenerationId === selected.id}
                        className="inline-flex h-10 items-center justify-center gap-2 rounded-xl border border-red-500/30 bg-red-500/10 px-3.5 text-sm font-medium text-red-300 transition-colors hover:bg-red-500/20 disabled:cursor-not-allowed disabled:opacity-70"
                      >
                        {busyGenerationId === selected.id ? (
                          <Loader2 className="h-4 w-4 animate-spin" />
                        ) : (
                          <Trash2 className="h-4 w-4" />
                        )}
                        删除
                      </button>
                    )}
                  </div>
                </div>

                <ReferenceCounts generation={selected} />
                <GenerationReferenceImages generation={selected} />

                <div className="space-y-1">
                  <p className="text-xs font-medium text-foreground/40">
                    {isRegionEditPrompt(selected.prompt) ? '提交给模型的提示词' : '提示词'}
                  </p>
                  <div className="rounded-xl border border-border/70 bg-card/40 p-3">
                    <p className="text-sm leading-relaxed text-foreground/80 whitespace-pre-wrap break-words">
                      {selected.prompt || '无提示词'}
                    </p>
                  </div>
                </div>

                <div className="space-y-1">
                  <p className="text-xs font-medium text-foreground/40">
                    站内地址（需登录）
                  </p>
                  <div className="rounded-xl border border-border/70 bg-card/40 p-3">
                    <div className="flex items-start gap-2">
                      <p className="min-w-0 flex-1 break-all text-xs leading-5 text-foreground/70">
                        {stableUrl || '-'}
                      </p>
                      {stableUrl && (
                        <button
                          onClick={() => void copyText(stableUrl, '已复制站内地址')}
                          className="shrink-0 rounded-lg p-1.5 text-foreground/40 transition-colors hover:bg-card/70 hover:text-foreground"
                          title="复制 URL"
                        >
                          <Copy className="w-4 h-4" />
                        </button>
                      )}
                    </div>
                  </div>
                </div>

                {typeof permalink === 'string' && /^https:\/\//i.test(permalink) && !/[?&]X-Amz-Signature=/i.test(permalink) && (
                  <div className="space-y-1">
                    <p className="text-xs font-medium text-foreground/40">
                      详情链接
                    </p>
                    <div className="rounded-xl border border-border/70 bg-card/40 p-3">
                      <div className="flex items-start gap-2">
                        <a
                          href={permalink}
                          target="_blank"
                          rel="noreferrer"
                          className="min-w-0 flex-1 break-all text-xs leading-5 text-foreground/70 underline underline-offset-2 transition-colors hover:text-foreground"
                        >
                          {permalink}
                        </a>
                        <div className="flex shrink-0 items-center gap-1">
                          <button
                            onClick={() => void copyText(permalink, '已复制 Permalink')}
                            className="rounded-lg p-1.5 text-foreground/40 transition-colors hover:bg-card/70 hover:text-foreground"
                            title="复制 Permalink"
                          >
                            <Copy className="w-4 h-4" />
                          </button>
                          <a
                            href={permalink}
                            target="_blank"
                            rel="noreferrer"
                            className="rounded-lg p-1.5 text-foreground/40 transition-colors hover:bg-card/70 hover:text-foreground"
                            title="打开链接"
                          >
                            <ExternalLink className="w-4 h-4" />
                          </a>
                        </div>
                      </div>
                    </div>
                  </div>
                )}

                {typeof selected.params?.revised_prompt === 'string' && selected.params.revised_prompt && (
                  <div className="space-y-1">
                    <p className="text-xs font-medium text-foreground/40">
                      改写提示词
                    </p>
                    <div className="rounded-xl border border-border/70 bg-card/40 p-3">
                      <div className="flex items-start gap-2">
                        <p className="min-w-0 flex-1 break-words text-xs leading-5 text-foreground/70">
                          {selected.params.revised_prompt}
                        </p>
                        <button
                          onClick={() => void copyText(selected.params.revised_prompt as string, '已复制改写提示词')}
                          className="shrink-0 rounded-lg p-1.5 text-foreground/40 transition-colors hover:bg-card/70 hover:text-foreground"
                          title="复制改写提示词"
                        >
                          <Copy className="w-4 h-4" />
                        </button>
                      </div>
                    </div>
                  </div>
                )}
              </div>
            </aside>
          </div>
        </div>
      )}

      {selectedFailedTask && (
        <div
          className="fixed inset-0 z-[100] bg-background/80 backdrop-blur-sm flex items-center justify-center p-4"
          onClick={onCloseFailed}
          role="dialog"
          aria-modal="true"
          aria-labelledby="error-modal-title"
        >
          <div
            className="bg-card/95 border border-red-500/30 rounded-2xl p-6 w-full max-w-md max-h-[90dvh] overflow-y-auto"
            onClick={(event) => event.stopPropagation()}
          >
            <div className="flex items-center gap-3 mb-4">
              <div className="w-10 h-10 bg-red-500/20 rounded-xl flex items-center justify-center">
                <AlertCircle className="w-5 h-5 text-red-400" />
              </div>
              <div>
                <h2 id="error-modal-title" className="text-lg font-medium text-foreground">
                  {selectedFailedTask.status === 'cancelled' ? '任务已取消' : '生成失败'}
                </h2>
                <p className="text-xs text-foreground/40">
                  {formatDate(selectedFailedTask.createdAt)}
                </p>
              </div>
            </div>

            <div className="space-y-3">
              <div>
                <p className="text-xs text-foreground/50 mb-1">错误详情</p>
                <div className="p-3 bg-red-500/10 border border-red-500/20 rounded-lg">
                  <p className="text-sm text-red-300 whitespace-pre-wrap [overflow-wrap:anywhere]">
                    {selectedFailedTask.errorMessage}
                  </p>
                  <p className="mt-2 text-xs text-muted-foreground break-all">任务编号 {selectedFailedTask.id}</p>
                </div>
              </div>

              {selectedFailedTask.prompt && (
                <div>
                  <p className="text-xs text-foreground/50 mb-1">提示词</p>
                  <p className="text-sm text-foreground/70 break-words">
                    {selectedFailedTask.prompt}
                  </p>
                </div>
              )}

              {selectedFailedTask.model && (
                <div>
                  <p className="text-xs text-foreground/50 mb-1">模型</p>
                  <p className="text-sm text-foreground/70">{selectedFailedTask.model}</p>
                </div>
              )}
            </div>

            <button
              onClick={onCloseFailed}
              className="mt-6 w-full py-2.5 bg-card/60 border border-border/70 text-foreground rounded-xl hover:bg-card/80 transition-colors text-sm font-medium"
              autoFocus
            >
              关闭
            </button>
          </div>
        </div>
      )}
    </>, document.body
  );
}
