'use client';
/* eslint-disable @next/next/no-img-element */

import { memo, useCallback, useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from 'react';
import dynamic from 'next/dynamic';
import {
  Maximize2,
  X,
  Play,
  Image as ImageIcon,
  Sparkles,
  Loader2,
  AlertCircle,
  ExternalLink,
  Pencil,
  Trash2,
} from 'lucide-react';
import { resultRowHeights } from './result-rows';
import { MediaPreview } from '@/components/ui/media-preview';
import { useVideoHover } from '@/components/ui/video-playback';
import type { Generation } from '@/types';
import { toast } from '@/components/ui/toaster';
import { displayPromptTitle } from '@/lib/region-edit-document';

const ResultGalleryLightbox = dynamic(
  () => import('./result-gallery-lightbox').then((mod) => mod.ResultGalleryLightbox),
  { ssr: false }
);

// 任务类型
export interface Task {
  id: string;
  prompt: string;
  model?: string;
  modelId?: string;
  type?: string;
  status: 'pending' | 'processing' | 'completed' | 'failed' | 'cancelled';
  progress?: number; // 0-100
  errorMessage?: string;
  result?: Generation;
  createdAt: number;
  persisted?: boolean;
}

interface ResultGalleryProps {
  generations: Generation[];
  tasks?: Task[];
  onRemoveTask?: (taskId: string) => void;
  onClearFailedTasks?: () => void;
  onRemoveGeneration?: (generation: Generation) => void;
  onReuseGeneration?: (generation: Generation, target: 'image' | 'video') => void;
  onEditGeneration?: (generation: Generation) => void;
  hasRegionDraft?: (generationId: string) => boolean;
  busyGenerationId?: string | null;
  clearingFailedTasks?: boolean;
}

const MEDIA_ROOT_MARGIN = '160px 0px';
const CARD_CONTAIN_STYLE: CSSProperties = {
  contentVisibility: 'auto',
  contain: 'layout paint style',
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

const isVideoGeneration = (gen: Generation) => gen.type.includes('video');

const TASK_RATIO = 16 / 9;

function initialRatio(generation: Generation) {
  const [width, height] = (generation.params.aspectRatio || '').split(/[:x]/).map(Number);
  const ratio = width / height;
  return ratio > 0 && Number.isFinite(ratio) ? ratio : isVideoGeneration(generation) ? TASK_RATIO : 1;
}

function useResultRows(generations: Generation[], taskCount: number) {
  const strip = useRef<HTMLDivElement>(null);
  const empty = generations.length + taskCount === 0;
  const [size, setSize] = useState({ width: 0, gap: 0, target: 0 });
  const [measured, setMeasured] = useState(() => new Map<string, number>());

  useLayoutEffect(() => {
    const element = strip.current;
    if (!element) return;
    const measure = () => {
      const width = element.getBoundingClientRect().width;
      const gap = parseFloat(getComputedStyle(element).columnGap) || 0;
      const target = window.matchMedia('(max-width: 640px)').matches
        ? Math.min(width * 0.295, 118)
        : Math.min(width * 0.4, Math.max(136, Math.min(window.innerHeight * 0.18, 176)));
      setSize(last => last.width === width && last.gap === gap && last.target === target
        ? last : { width, gap, target });
    };
    measure();
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measure);
    observer?.observe(element);
    window.addEventListener('resize', measure);
    return () => {
      observer?.disconnect();
      window.removeEventListener('resize', measure);
    };
  }, [empty]);

  useEffect(() => {
    const ids = new Set(generations.map(item => item.id));
    setMeasured(last => {
      if (Array.from(last.keys()).every(id => ids.has(id))) return last;
      return new Map(Array.from(last).filter(([id]) => ids.has(id)));
    });
  }, [generations]);

  const onRatio = useCallback((id: string, value: number) => {
    if (!Number.isFinite(value) || value <= 0) return;
    setMeasured(last => last.get(id) === value ? last : new Map(last).set(id, value));
  }, []);

  const ratios = generations.map(item => measured.get(item.id) ?? initialRatio(item));
  const all = new Array<number>(taskCount).fill(TASK_RATIO).concat(ratios);
  const heights = resultRowHeights(all, size.width, size.gap, size.target);
  return { strip, ratios, heights, onRatio };
}

function tileStyle(height: number | undefined, ratio = TASK_RATIO) {
  return { '--tile-ratio': ratio, '--row-height': height ? `${height}px` : undefined } as CSSProperties;
}

interface GenerationResultCardProps {
  ratio: number;
  height?: number;
  onRatio: (id: string, ratio: number) => void;
  generation: Generation;
  index: number;
  busyGenerationId: string | null;
  deferMedia: boolean;
  onSelect: (generation: Generation) => void;
  onRemoveGeneration?: (generation: Generation) => void;
  onEditGeneration?: (generation: Generation) => void;
  hasRegionDraft?: boolean;
}

const GenerationResultCard = memo(function GenerationResultCard({
  ratio,
  height,
  onRatio,
  generation,
  index,
  busyGenerationId,
  deferMedia,
  onSelect,
  onRemoveGeneration,
  onEditGeneration,
  hasRegionDraft,
}: GenerationResultCardProps) {
  const cardRef = useRef<HTMLDivElement>(null);
  const reportRatio = useCallback((value: number) => onRatio(generation.id, value), [generation.id, onRatio]);
  const [hasRequestedMedia, setHasRequestedMedia] = useState(!deferMedia);
  const isVideo = isVideoGeneration(generation);
  const { playing, stop, handlers } = useVideoHover(isVideo);
  const shouldLoadMedia = hasRequestedMedia || playing;
  const openTitle = isVideo ? '打开视频地址' : '打开图片地址';

  useEffect(() => {
    if (!deferMedia) {
      setHasRequestedMedia(true);
    }
  }, [deferMedia]);

  useEffect(() => {
    if (!deferMedia || hasRequestedMedia) return;

    const element = cardRef.current;
    if (!element) return;

    if (typeof IntersectionObserver === 'undefined') {
      setHasRequestedMedia(true);
      return;
    }

    const observer = new IntersectionObserver(
      ([entry]) => {
        if (!entry.isIntersecting) return;
        setHasRequestedMedia(true);
        observer.disconnect();
      },
      { rootMargin: MEDIA_ROOT_MARGIN }
    );

    observer.observe(element);
    return () => observer.disconnect();
  }, [deferMedia, hasRequestedMedia]);

  const handleClick = useCallback(() => {
    onSelect(generation);
  }, [generation, onSelect]);

  return (
    <div
      ref={cardRef}
      className="result-tile group relative cursor-pointer overflow-hidden rounded-lg border border-white/10 bg-white/[.025] transition-colors hover:border-white/50"
      style={{ ...CARD_CONTAIN_STYLE, ...tileStyle(height, ratio) }}
      {...handlers}
    >
      {shouldLoadMedia && <MediaPreview item={generation} title={displayPromptTitle(generation.prompt)}
        play={playing} onStop={stop} onRatio={reportRatio} />}
      <span className="result-index absolute left-2 top-2 rounded-md bg-black/60 px-1.5 py-1 text-[10px] tabular-nums text-white/90 group-hover:opacity-0">
        #{index + 1}
      </span>
      {isVideo && !playing && <div className="pointer-events-none absolute inset-0 grid place-items-center">
        <Play className="result-play h-8 w-8 rounded-full border border-white/20 bg-black/40 p-2.5 text-white" />
      </div>}
      {!isVideo && <div className="absolute inset-0 flex items-center justify-center opacity-0 group-hover:opacity-100 pointer-events-none transition-all duration-300 bg-gradient-to-t from-background/40 via-transparent to-transparent">
        <div className="w-12 h-12 bg-background/85 border border-border/80 rounded-full flex items-center justify-center shadow-lg transform translate-y-2 group-hover:translate-y-0 transition-transform duration-300 backdrop-blur-sm">
          <Maximize2 className="w-5 h-5 text-foreground/90" />
        </div>
      </div>}
      <button
        type="button"
        onClick={handleClick}
        aria-label={`预览${isVideo ? '视频' : '图片'} ${index + 1}`}
        className="absolute inset-0 rounded-lg focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-white/80"
      />
      <div
        className="result-actions absolute top-1 right-1 z-10 opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 [@media(hover:none)]:opacity-100 transition-all duration-300"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              openAssetInNewTab(generation.resultUrl);
            }}
            className="w-7 h-7 bg-card/85 border border-border/80 rounded-lg flex items-center justify-center text-foreground/80 hover:text-sky-400 hover:bg-sky-500/10 hover:border-sky-500/30 backdrop-blur-sm transition-all duration-200 shadow-md"
            title={openTitle}
            aria-label={openTitle}
          >
            <ExternalLink className="w-3.5 h-3.5" />
          </button>
          {onEditGeneration && !isVideo && (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                onEditGeneration(generation);
              }}
              className="w-7 h-7 bg-card/85 border border-border/80 rounded-lg flex items-center justify-center text-foreground/80 hover:text-sky-400 hover:bg-sky-500/10 hover:border-sky-500/30 backdrop-blur-sm transition-all duration-200 shadow-md"
              title={hasRegionDraft ? '继续编辑' : '区域编辑'}
              aria-label={hasRegionDraft ? '继续编辑' : '区域编辑'}
            >
              <Pencil className="w-3.5 h-3.5" />
            </button>
          )}
          {onRemoveGeneration && (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                onRemoveGeneration(generation);
              }}
              disabled={busyGenerationId === generation.id}
              className="w-7 h-7 bg-card/85 border border-border/80 rounded-lg flex items-center justify-center text-foreground/80 hover:text-red-400 hover:bg-red-500/15 hover:border-red-500/35 backdrop-blur-sm transition-all duration-200 shadow-md disabled:cursor-not-allowed disabled:opacity-70"
              title="删除作品"
            >
              {busyGenerationId === generation.id ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin text-red-400" />
              ) : (
                <Trash2 className="w-3.5 h-3.5" />
              )}
            </button>
          )}
        </div>
      </div>
      <div className="result-caption absolute bottom-0 left-0 right-0 p-3 bg-gradient-to-t from-background/90 via-background/40 to-transparent pointer-events-none">
        <p className="text-xs text-foreground/90 font-medium truncate tracking-wide">
          {displayPromptTitle(generation.prompt)}
        </p>
      </div>
    </div>
  );
});

export function ResultGallery({
  generations,
  tasks = [],
  onRemoveTask,
  onClearFailedTasks,
  onRemoveGeneration,
  onReuseGeneration,
  onEditGeneration,
  hasRegionDraft,
  busyGenerationId = null,
  clearingFailedTasks = false,
}: ResultGalleryProps) {
  const [selected, setSelected] = useState<Generation | null>(null);
  const [selectedFailedTask, setSelectedFailedTask] = useState<Task | null>(null);
  const isTaskVideo = (task: Task) => task.type?.includes('video') || task.model?.includes('video');
  const handleSelectGeneration = useCallback((generation: Generation) => {
    setSelected(generation);
  }, []);
  const handleRemoveGeneration = useCallback((generation: Generation) => {
    if (!onRemoveGeneration) return;
    void onRemoveGeneration(generation);
  }, [onRemoveGeneration]);
  const handleReuseGeneration = useCallback((generation: Generation, target: 'image' | 'video') => {
    if (!onReuseGeneration) return;
    setSelected(null);
    void onReuseGeneration(generation, target);
  }, [onReuseGeneration]);
  const handleEditGeneration = useCallback((generation: Generation) => {
    if (!onEditGeneration) return;
    setSelected(null);
    onEditGeneration(generation);
  }, [onEditGeneration]);

  // 过滤出正在进行的任务（不包括已完成的，已完成的会在 generations 中显示）
  // 同时排除已经存在于 generations 中的任务（通过 id 匹配）
  const generationIds = new Set(generations.map(g => g.id));
  const activeTasks = tasks.filter(t => 
    (t.status === 'pending' || t.status === 'processing') && !generationIds.has(t.id)
  );
  const failedTasks = tasks.filter(t => t.status === 'failed' || t.status === 'cancelled');
  
  const totalCount = generations.length + activeTasks.length;
  const failedCount = failedTasks.length;
  const empty = totalCount === 0 && failedCount === 0;
  const taskCount = activeTasks.length + failedCount;
  const { strip, heights, ratios, onRatio } = useResultRows(generations, taskCount);
  const deferCompletedMedia = generations.length > 4;

  useEffect(() => {
    if (!selectedFailedTask) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setSelectedFailedTask(null);
    };
    document.addEventListener('keydown', handleKeyDown);
    return () => document.removeEventListener('keydown', handleKeyDown);
  }, [selectedFailedTask]);

  useEffect(() => {
    if (!selected) return;
    const stillExists = generations.some((generation) => generation.id === selected.id);
    if (!stillExists) {
      setSelected(null);
    }
  }, [generations, selected]);

  useEffect(() => {
    if (!selected) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setSelected(null);
    };
    document.addEventListener('keydown', handleKeyDown);
    return () => document.removeEventListener('keydown', handleKeyDown);
  }, [selected]);

  return (
    <>
      <div className="surface bg-card overflow-hidden flex flex-col h-full">
        {/* Header */}
        <div className="px-3 py-2 sm:px-4 sm:py-2.5 border-b border-border/70 shrink-0">
          <div className="flex items-center justify-between gap-3">
            <div className="flex items-center gap-3">
              <div className="w-8 h-8 bg-card/60 border border-border/70 rounded-xl flex items-center justify-center">
                <Sparkles className="w-5 h-5 text-foreground" />
              </div>
              <div className="flex flex-wrap items-baseline gap-x-3">
                <h2 className="text-sm font-medium text-foreground">生成结果</h2>
                <p className="text-xs text-foreground/50">
                  {activeTasks.length > 0 ? `${activeTasks.length} 个任务进行中 · ` : ''}
                  {generations.length} 个作品
                  {failedCount > 0 ? ` · ${failedCount} 个错误` : ''}
                </p>
              </div>
            </div>
            {failedCount > 0 && onClearFailedTasks && (
              <button
                type="button"
                onClick={onClearFailedTasks}
                disabled={clearingFailedTasks}
                className="inline-flex shrink-0 items-center gap-1.5 rounded-lg border border-red-500/30 bg-red-500/10 px-3 py-2 text-xs font-medium text-red-300 transition-colors hover:bg-red-500/20 disabled:cursor-not-allowed disabled:opacity-70"
              >
                {clearingFailedTasks ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <Trash2 className="w-3.5 h-3.5" />
                )}
                清理错误
              </button>
            )}
          </div>
        </div>

        <div className={`p-2.5 sm:p-3 flex-1 overflow-y-auto overscroll-contain min-h-0 [contain:layout_paint] ${empty ? '' : '[scrollbar-gutter:stable]'}`}>
          {empty ? (
            <div className="h-full min-h-20 flex flex-col items-center justify-center border border-dashed border-border/70 rounded-xl">
              <div className="w-12 h-12 bg-card/60 rounded-2xl hidden sm:flex items-center justify-center mb-2">
                <ImageIcon className="w-8 h-8 text-foreground/30" />
              </div>
              <p className="text-foreground/50">暂无生成结果</p>
              <p className="text-foreground/50 text-center text-xs sm:text-sm mt-1">提交任务后，可在这里查看进度和下载作品</p>
            </div>
          ) : (
            <div ref={strip} className="result-strip flex flex-wrap content-start items-start gap-2.5">
              {/* 正在进行的任务 */}
              {activeTasks.map((task, index) => (
                <div
                  key={task.id}
                  style={tileStyle(heights[index])}
                  className="result-tile group relative aspect-video bg-card/60 rounded-xl overflow-hidden border border-sky-500/30"
                >
                  {/* 加载动画背景 */}
                  <div className="task-status absolute inset-0 flex flex-col items-center justify-center bg-gradient-to-br from-sky-500/10 to-emerald-500/10">
                    <Loader2 className="w-8 h-8 text-foreground/60 animate-spin mb-2" />
                    <p className="text-xs text-foreground/60">
                      {task.status === 'processing' ? '生成中...' : '排队中...'}
                    </p>
                    {/* 进度显示 */}
                    {typeof task.progress === 'number' && task.progress > 0 && (
                      <div className="task-progress mt-2 w-24">
                        <div className="h-1.5 bg-card/60 rounded-full overflow-hidden">
                          <div 
                            className="h-full bg-foreground transition-all duration-300"
                            style={{ width: `${task.progress}%` }}
                          />
                        </div>
                        <p className="text-[10px] text-foreground/50 text-center mt-1">{task.progress}%</p>
                      </div>
                    )}
                  </div>
                  {/* 任务类型标签 */}
                  <div className="task-kind absolute top-2 left-2 px-2 py-1 bg-sky-500/50 rounded-md flex items-center gap-1">
                    {isTaskVideo(task) ? (
                      <>
                        <Play className="w-3 h-3 text-foreground" />
                        <span className="text-[10px] text-foreground">VIDEO</span>
                      </>
                    ) : (
                      <>
                        <ImageIcon className="w-3 h-3 text-foreground" />
                        <span className="text-[10px] text-foreground">IMAGE</span>
                      </>
                    )}
                  </div>
                  {/* 取消按钮 */}
                  {onRemoveTask && (
                    <button
                      aria-label="取消任务" onClick={() => onRemoveTask(task.id)}
                      className="absolute top-2 right-2 p-1.5 bg-background/70 border border-border/70 rounded-md hover:bg-red-500/40 transition-colors"
                    >
                      <X className="w-3 h-3 text-foreground" />
                    </button>
                  )}
                  {/* 提示词 */}
                  <div className="task-caption result-caption absolute bottom-0 left-0 right-0 p-3 bg-gradient-to-t from-background/80 via-background/30 to-transparent">
                    <p className="text-xs text-foreground/80 truncate">{displayPromptTitle(task.prompt)}</p>
                  </div>
                </div>
              ))}

              {/* 失败的任务 */}
              {failedTasks.map((task, index) => (
                <div
                  key={task.id}
                  style={tileStyle(heights[activeTasks.length + index])}
                  className={`result-tile group relative aspect-video bg-card/60 rounded-xl overflow-hidden border border-red-500/30 ${
                    task.errorMessage ? 'cursor-pointer' : ''
                  }`}
                  onClick={() => task.errorMessage && setSelectedFailedTask(task)}
                >
                  <div className="task-status absolute inset-0 flex flex-col items-center justify-center bg-red-500/10">
                    <AlertCircle className="w-8 h-8 text-red-300 mb-2" />
                    <p className="text-xs text-red-300">
                      {task.status === 'cancelled' ? '已取消' : '生成失败'}
                    </p>
                    {task.errorMessage && (
                      <>
                        <p className="task-error text-xs text-red-300/70 mt-1 px-4 text-center truncate max-w-full">
                          {task.errorMessage}
                        </p>
                        <p className="task-error text-[10px] text-red-300/50 mt-2 opacity-0 group-hover:opacity-100 transition-opacity">
                          点击查看详情
                        </p>
                      </>
                    )}
                  </div>
                  {/* 移除按钮 */}
                  {onRemoveTask && (
                    <button
                      onClick={(e) => {
                        e.stopPropagation();
                        onRemoveTask(task.id);
                      }}
                      className="absolute top-2 right-2 p-1.5 bg-background/70 border border-border/70 rounded-md hover:bg-background/90 transition-colors"
                    >
                      <X className="w-3 h-3 text-foreground" />
                    </button>
                  )}
                  <div className="task-caption result-caption absolute bottom-0 left-0 right-0 p-3 bg-gradient-to-t from-background/80 via-background/30 to-transparent">
                    <p className="text-xs text-foreground/80 truncate">{displayPromptTitle(task.prompt)}</p>
                  </div>
                </div>
              ))}

              {/* 已完成的生成结果 */}
              {generations.map((gen, index) => (
                <GenerationResultCard
                  key={gen.id}
                  generation={gen}
                  ratio={ratios[index]}
                  height={heights[taskCount + index]}
                  onRatio={onRatio}
                  index={index}
                  busyGenerationId={busyGenerationId}
                  deferMedia={deferCompletedMedia}
                  onSelect={handleSelectGeneration}
                  onRemoveGeneration={onRemoveGeneration ? handleRemoveGeneration : undefined}
                  onEditGeneration={onEditGeneration ? handleEditGeneration : undefined}
                  hasRegionDraft={hasRegionDraft?.(gen.id)}
                />
              ))}
            </div>
          )}
        </div>
      </div>

      {(selected || selectedFailedTask) && (
        <ResultGalleryLightbox
          selected={selected}
          selectedFailedTask={selectedFailedTask}
          busyGenerationId={busyGenerationId}
          onCloseSelected={() => setSelected(null)}
          onCloseFailed={() => setSelectedFailedTask(null)}
          onReuseGeneration={onReuseGeneration ? handleReuseGeneration : undefined}
          onEditGeneration={onEditGeneration ? handleEditGeneration : undefined}
          hasRegionDraft={Boolean(selected && hasRegionDraft?.(selected.id))}
          onRemoveGeneration={onRemoveGeneration ? handleRemoveGeneration : undefined}
        />
      )}
    </>
  );
}
