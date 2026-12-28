'use client';
/* eslint-disable @next/next/no-img-element */

import { useState, useEffect, useRef, useCallback, useMemo } from 'react';
import { readApiJson } from '@/lib/client-network';
import { useMediaLinks } from '@/lib/use-media-links';
import dynamic from 'next/dynamic';
import { useSession } from 'next-auth/react';
import {
  Trash2,
  Video,
  Image as ImageIcon,
  X,
  CheckSquare,
  Square,
  History,
  Loader2,
} from 'lucide-react';
import { toast } from '@/components/ui/toaster';
import type { Generation } from '@/types';
import {
  isTerminalGenerationStatus,
  mergeGenerationsById,
  replaceActiveTasks,
} from '@/lib/generation-state';
import { useActiveMedia } from '@/components/generator/use-active-media';
import { EmptyState } from '@/components/ui/empty-state';
import { CustomSelect } from '@/components/ui/select-custom';

const historySortOptions = [
  { value: 'latest', label: '最新创建' },
  { value: 'oldest', label: '最早创建' },
];

const ConfirmDialog = dynamic(
  () => import('@/components/ui/confirm-dialog').then((mod) => mod.ConfirmDialog),
  { ssr: false }
);

const FullscreenViewer = dynamic(
  () => import('@/components/history/fullscreen-viewer').then((mod) => mod.FullscreenViewer),
  { ssr: false }
);

const HistoryMediaList = dynamic(
  () => import('@/components/history/history-media-list').then((mod) => mod.HistoryMediaList),
  {
    ssr: false,
    loading: () => (
      <div className="space-y-3">
        {Array.from({ length: 4 }).map((_, i) => (
          <div key={i} className="w-full flex gap-4 p-4 bg-card/20 border border-border/50 rounded-2xl animate-pulse">
            <div className="w-20 h-20 sm:w-24 sm:h-24 bg-card/60 rounded-xl shrink-0" />
            <div className="flex-1 min-w-0 space-y-3 py-1">
              <div className="h-4 bg-card/60 rounded w-1/3" />
              <div className="h-3 bg-card/60 rounded w-1/4" />
              <div className="h-2 bg-card/60 rounded w-1/2" />
            </div>
          </div>
        ))}
      </div>
    ),
  }
);

// 任务类型
interface Task {
  id: string;
  prompt: string;
  type: string;
  status: 'pending' | 'processing';
  progress?: number; // 0-100
  modelId?: string;
  model?: string;
  createdAt: number;
  updatedAt?: number;
}

type Badge = {
  label: string;
  icon: any;
};

// 纯函数 - 移到组件外部避免重复创建
const isVideoType = (gen: Generation) => gen.type.includes('video');
const isTaskVideoType = (type: string) => type?.includes('video');

const HISTORY_PAGE_SIZE = 24;
const HISTORY_RESYNC_INTERVAL_MS = 30_000;
const HISTORY_STATUS_FILTER = 'completed';

type HistoryFilter = 'all' | 'video' | 'image';
type HistoryMediaKind = 'all' | 'video' | 'image';

const getHistoryMediaKind = (filter: HistoryFilter): HistoryMediaKind => {
  if (filter === 'video' || filter === 'image') return filter;
  return 'all';
};

function resolveGenerationBadge(gen: Generation): Badge {
  const video = isVideoType(gen);
  return { label: gen.params.modelName || gen.params.model || (video ? '视频' : '图片'), icon: video ? Video : ImageIcon };
}

function resolveTaskBadge(task: Task): Badge {
  const video = isTaskVideoType(task.type);
  return { label: task.model || (video ? '视频' : '图片'), icon: video ? Video : ImageIcon };
}

export default function HistoryPage() {
  const { data } = useSession();
  return <ViewerHistory key={data?.user.id} />;
}

function ViewerHistory() {
  const { data: session, update } = useSession();
  const [records, setGenerations] = useState<Generation[]>([]);
  const { items: generations } = useMediaLinks(records);
  const [pendingTasks, setPendingTasks] = useState<Task[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [hasMore, setHasMore] = useState(true);
  const [page, setPage] = useState(1);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const selected = selectedId && generations.find(item => item.id === selectedId && item.resultUrl);
  const view = useCallback((item: Generation) => setSelectedId(item.id), []);
  const [filter, setFilter] = useState<HistoryFilter>('all');
  const [selectMode, setSelectMode] = useState(false);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [searchQuery, setSearchQuery] = useState('');
  const [sortOrder, setSortOrder] = useState<'latest' | 'oldest'>('latest');
  const [query, setQuery] = useState('');
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    const timeout = setTimeout(() => setQuery(searchQuery.trim()), 300);
    return () => clearTimeout(timeout);
  }, [searchQuery]);
  const [deleting, setDeleting] = useState(false);
  const [showDeleteConfirm, setShowDeleteConfirm] = useState<{type: 'single'|'batch'|'all', id?: string} | null>(null);
  const requestRef = useRef<AbortController>();
  const loadingRef = useRef(false);
  const lastResyncAtRef = useRef(0);
  const lastLoadedHistoryKindRef = useRef<HistoryMediaKind | null>(null);
  const historyMediaKindRef = useRef<HistoryMediaKind>('all');
  const historyMediaKind = getHistoryMediaKind(filter);

  useEffect(() => {
    historyMediaKindRef.current = historyMediaKind;
  }, [historyMediaKind]);

  const loadHistory = useCallback(async (
    pageNum: number,
    append = false,
    force = false,
    kindOverride?: HistoryMediaKind,
    includePending = false
  ) => {
    if (loadingRef.current && !force) return;
    requestRef.current?.abort();
    const controller = new AbortController();
    requestRef.current = controller;
    loadingRef.current = true;
    
    if (append) {
      setLoadingMore(true);
    } else {
      setLoading(true);
    }
    
    try {
      const requestKind = kindOverride || historyMediaKindRef.current;
      const params = new URLSearchParams({
        page: String(pageNum),
        limit: String(HISTORY_PAGE_SIZE),
        kind: requestKind,
        status: HISTORY_STATUS_FILTER,
      });
      if (query) params.set('q', query);
      if (sortOrder === 'oldest') params.set('order', sortOrder);
      if (includePending && !append && pageNum === 1) {
        params.set('includePending', 'true');
        params.set('pendingKind', 'all');
        params.set('pendingLimit', '50');
      }
      const data = await readApiJson<{ data?: Generation[]; pending?: Task[]; hasMore?: boolean }>(
        '/api/user/history?' + params.toString(), { signal: controller.signal }
      );
      if (controller.signal.aborted) return;
      setFailed(false);
      setPage(pageNum);
      const newGenerations = data.data || [];
      const terminalIds = new Set<string>(
        newGenerations
          .filter((generation: Generation) => isTerminalGenerationStatus(generation.status))
          .map((generation: Generation) => generation.id)
      );

      if (append) {
        setGenerations((prev) => mergeGenerationsById(prev, newGenerations));
      } else {
        setGenerations(mergeGenerationsById([], newGenerations));
        setSelectedIds(prev => prev.size ? new Set(Array.from(prev).filter(id => terminalIds.has(id))) : prev);
      }

      if (Array.isArray(data.pending)) {
        const tasks: Task[] = data.pending.map((task: {
          id: string;
          prompt: string;
          type: string;
          status: string;
          progress?: number;
          modelId?: string;
          model?: string;
          createdAt: number;
          updatedAt?: number;
        }) => ({
          id: task.id,
          prompt: task.prompt,
          type: task.type,
          status: task.status as 'pending' | 'processing',
          progress: typeof task.progress === 'number' ? task.progress : 0,
          modelId: task.modelId,
          model: task.model,
          createdAt: task.createdAt,
          updatedAt: task.updatedAt,
        }));
        setPendingTasks((prev) => replaceActiveTasks(prev, tasks));
      } else if (terminalIds.size > 0) {
        setPendingTasks((prev) =>
          prev.filter((task) => !terminalIds.has(task.id))
        );
      }

      setHasMore(Boolean(data.hasMore ?? newGenerations.length === HISTORY_PAGE_SIZE));
    } catch (err) {
      if (!controller.signal.aborted) setFailed(true);
    } finally {
      if (controller.signal.aborted) return;
      loadingRef.current = false;
      setLoading(false);
      setLoadingMore(false);
    }
  }, [query, sortOrder]);

  useActiveMedia('all', pendingTasks, pending => {
    setPendingTasks(pending.filter((t): t is Task => t.status === 'pending' || t.status === 'processing'));
  }, async () => {
    await Promise.all([update(), loadHistory(1, false, true, undefined, true)]);
  });

  const initialLoadRef = useRef(false);
  useEffect(() => {
    if (!session?.user?.id) return;
    setSelectedIds(new Set());
    setSelectMode(false);
    initialLoadRef.current = true;
    lastResyncAtRef.current = Date.now();
    lastLoadedHistoryKindRef.current = historyMediaKindRef.current;
    let disposed = false;
    queueMicrotask(() => {
      if (!disposed) void loadHistory(1, false, true, historyMediaKindRef.current, true);
    });
    return () => {
      disposed = true;
      requestRef.current?.abort();
    };
  }, [session?.user?.id, loadHistory]);

  useEffect(() => {
    if (!session?.user?.id || !initialLoadRef.current) return;
    if (lastLoadedHistoryKindRef.current === historyMediaKind) return;

    lastLoadedHistoryKindRef.current = historyMediaKind;
    setPage(1);
    setGenerations([]);
    setHasMore(true);
    setSelectMode(false);
    setSelectedIds(new Set());
    void loadHistory(1, false, true, historyMediaKind);
  }, [filter, historyMediaKind, loadHistory, session?.user?.id]);

  useEffect(() => {
    if (!session?.user?.id || !initialLoadRef.current) return;

    const resync = () => {
      const now = Date.now();
      if (now - lastResyncAtRef.current < HISTORY_RESYNC_INTERVAL_MS) {
        return;
      }

      lastResyncAtRef.current = now;
      void loadHistory(1, false, true, undefined, true);
    };
    const handleVisibilityChange = () => {
      if (document.visibilityState === 'visible') {
        resync();
      }
    };

    window.addEventListener('focus', resync);
    document.addEventListener('visibilitychange', handleVisibilityChange);

    return () => {
      window.removeEventListener('focus', resync);
      document.removeEventListener('visibilitychange', handleVisibilityChange);
    };
  }, [loadHistory, session?.user?.id]);

  useEffect(() => {
    if (!failed) return;
    const retry = () => void loadHistory(1, false, true, undefined, true);
    window.addEventListener('online', retry);
    return () => window.removeEventListener('online', retry);
  }, [failed, loadHistory]);

  const downloadFile = useCallback(async (url: string, id: string, type: string, downloadUrl?: string) => {
    if (!url) {
      toast({
        title: '下载失败',
        description: '文件地址不存在',
        variant: 'destructive',
      });
      return;
    }

    const extension = type.includes('video') ? 'mp4' : 'png';
    try {
      const { downloadAsset } = await import('@/lib/download');
      await downloadAsset(url, `sanhub-${id}.${extension}`, downloadUrl);
    } catch {
      toast({
        title: '下载失败',
        description: '请稍后重试',
        variant: 'destructive',
      });
    }
  }, []);

  // 删除失败记录
  const handleDeleteFailed = async () => {
    setDeleting(true);
    try {
      const res = await fetch('/api/user/history/delete', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'all-errors' }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error);
      toast({ title: '清除成功', description: `已删除 ${data.deletedCount} 条失败记录` });
      setPage(1);
      void loadHistory(1, false, true);
    } catch (error) {
      toast({
        title: '清除失败',
        description: error instanceof Error ? error.message : '清除失败',
        variant: 'destructive',
      });
    } finally {
      setDeleting(false);
      setShowDeleteConfirm(null);
    }
  };

  // 删除媒体文件
  const handleDeleteMedia = async (action: 'single' | 'batch' | 'all', id?: string) => {
    setDeleting(true);
    try {
      const body: any = { action };
      if (action === 'single' && id) {
        body.id = id;
      } else if (action === 'batch') {
        body.ids = Array.from(selectedIds);
      }

      const res = await fetch('/api/user/history/delete', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });

      const data = await res.json();
      if (!res.ok) throw new Error(data.error);

      toast({
        title: '删除成功',
        description: `已删除 ${data.deletedCount} 个作品`,
      });

      // 刷新列表
      setGenerations(current => current.filter(item => action === 'single' ? item.id !== id
        : action === 'batch' ? !selectedIds.has(item.id) : false));
      setSelectedId(null);
      setSelectedIds(new Set());
      setSelectMode(false);
      setPage(1);
      void loadHistory(1, false, true);
    } catch (error) {
      toast({
        title: '删除失败',
        description: error instanceof Error ? error.message : '删除失败',
        variant: 'destructive',
      });
    } finally {
      setDeleting(false);
      setShowDeleteConfirm(null);
    }
  };

  // 切换选择
  const toggleSelect = useCallback((id: string) => {
    setSelectedIds(prev => {
      const next = new Set(prev);
      if (next.has(id)) {
        next.delete(id);
      } else {
        if (next.size < 100) next.add(id);
      }
      return next;
    });
  }, []);

  // 全选/取消全选
  const toggleSelectAll = () => {
    if (selectedIds.size === Math.min(100, searchedGenerations.length)) {
      setSelectedIds(new Set());
    } else {
      setSelectedIds(new Set(searchedGenerations.slice(0, 100).map(g => g.id)));
    }
  };

  
  // 缓存已完成作品的过滤结果
  const completedGenerations = useMemo(() =>
    generations.filter(g =>
      g.resultUrl &&
      g.status !== 'pending' &&
      g.status !== 'processing'
    ),
    [generations]
  );

  // 缓存失败/取消的记录
  const failedGenerations = useMemo(() =>
    generations.filter(g =>
      g.status === 'failed' || g.status === 'cancelled'
    ),
    [generations]
  );

  // 缓存过滤后的作品列表
  const filteredGenerations = useMemo(() => {
    if (filter === 'all') return completedGenerations;
    if (filter === 'video') return completedGenerations.filter(g => isVideoType(g));
    return completedGenerations.filter(g => !isVideoType(g));
  }, [completedGenerations, filter]);

  // 缓存过滤后的 pending 任务
  const filteredTasks = useMemo(() => {
    if (filter === 'all') return pendingTasks;
    if (filter === 'video') return pendingTasks.filter(t => isTaskVideoType(t.type));
    return pendingTasks.filter(t => !isTaskVideoType(t.type));
  }, [pendingTasks, filter]);

  // Live search and sort on completed generations
  const searchedGenerations = useMemo(() => {
    let result = [...filteredGenerations];
    
    // Live Search
    if (searchQuery.trim()) {
      const q = searchQuery.trim().toLowerCase();
      result = result.filter(
        (g) =>
          (g.prompt || '').toLowerCase().includes(q) ||
          (g.params?.model || '').toLowerCase().includes(q) ||
          (g.params?.modelName || '').toLowerCase().includes(q)
      );
    }
    
    // Live Sort
    result.sort((a, b) => {
      const timeA = a.createdAt || 0;
      const timeB = b.createdAt || 0;
      return sortOrder === 'latest' ? timeB - timeA : timeA - timeB;
    });
    
    return result;
  }, [filteredGenerations, searchQuery, sortOrder]);

  // 缓存统计数据
  const stats = useMemo(() => ({
    total: completedGenerations.length,
    pending: pendingTasks.length,
    videos: completedGenerations.filter(g => isVideoType(g)).length,
    images: completedGenerations.filter(g => !isVideoType(g)).length,
    failed: failedGenerations.length,
  }), [completedGenerations, pendingTasks.length, failedGenerations.length]);

  return (
    <>
      <div className="max-w-7xl mx-auto flex min-h-[600px] flex-col lg:h-[calc(100dvh-100px)] pt-2">
        {/* Header */}
        <div className="shrink-0 flex flex-col md:flex-row md:items-end md:justify-between gap-3 lg:gap-4 mb-4 select-none">
          <div className="app-heading"><h1>历史记录</h1><em>History</em></div>
        </div>

        {/* Top Horizontal Stats Card */}
        <div className="app-panel shrink-0 p-4 flex justify-between items-center w-full mb-5 text-center select-none tabular-nums">
          <div className="flex-1 min-w-0">
            <p className="text-xl sm:text-2xl font-medium tracking-tight">{stats.pending}</p>
            <p className="text-[10px] sm:text-xs text-muted-foreground mt-1 font-light">进行中</p>
          </div>
          <div className="w-px h-6 bg-border/40 shrink-0" />
          <div className="flex-1 min-w-0">
            <p className="text-xl sm:text-2xl font-light text-foreground">{stats.total}</p>
            <p className="text-[10px] sm:text-xs text-muted-foreground mt-1 font-light">已加载</p>
          </div>
          <div className="w-px h-6 bg-border/40 shrink-0" />
          <div className="flex-1 min-w-0">
            <p className="text-xl sm:text-2xl font-light text-foreground">{stats.videos}</p>
            <p className="text-[10px] sm:text-xs text-muted-foreground mt-1 font-light">视频</p>
          </div>
          <div className="w-px h-6 bg-border/40 shrink-0" />
          <div className="flex-1 min-w-0">
            <p className="text-xl sm:text-2xl font-light text-foreground">{stats.images}</p>
            <p className="text-[10px] sm:text-xs text-muted-foreground mt-1 font-light">图像</p>
          </div>
        </div>

        {/* Filter Tabs & Actions */}
        <div className="shrink-0 flex flex-wrap items-center justify-between gap-3 lg:gap-4 mb-4 select-none">
          <div className="flex items-center gap-1.5 lg:gap-2 overflow-x-auto no-scrollbar -mx-2 px-2">
            {(['all', 'video', 'image'] as const).map((f) => (
              <button
                key={f}
                aria-pressed={filter === f} onClick={() => setFilter(f)}
                className={`px-4 py-1.5 rounded-full text-xs font-medium transition-all shrink-0 ${
                  filter === f
                    ? 'bg-foreground text-background shadow-md'
                    : 'bg-card/60 text-foreground/60 hover:bg-card/75 hover:text-foreground'
                }`}
              >
                {f === 'all' ? '全部' : f === 'video' ? '视频' : '图像'}
              </button>
            ))}
          </div>

          {/* Action Buttons */}
          <div className="flex items-center gap-2">
            {selectMode ? (
              <>
                <button
                  disabled={!searchedGenerations.length} onClick={toggleSelectAll}
                  className="flex items-center gap-1.5 px-3 py-1.5 bg-card/60 text-foreground/60 rounded-full text-xs hover:bg-card/70 hover:text-foreground transition-all font-medium border border-border/80"
                >
                  {selectedIds.size > 0 && selectedIds.size === Math.min(100, searchedGenerations.length) ? (
                    <CheckSquare className="w-3.5 h-3.5 text-sky-400" />
                  ) : (
                    <Square className="w-3.5 h-3.5" />
                  )}
                  {selectedIds.size > 0 ? `已选 ${selectedIds.size}` : searchedGenerations.length > 100 ? '选前 100 条' : '全选'}
                </button>
                <button
                  onClick={() => setShowDeleteConfirm({type: 'batch'})}
                  disabled={selectedIds.size === 0 || deleting}
                  className="flex items-center gap-1.5 px-3 py-1.5 bg-red-500/10 border border-red-500/20 text-red-400 rounded-full text-xs hover:bg-red-500/20 transition-all disabled:opacity-50 font-medium"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  删除选中
                </button>
                <button
                  onClick={() => {
                    setSelectMode(false);
                    setSelectedIds(new Set());
                  }}
                  className="flex items-center gap-1.5 px-3 py-1.5 bg-card/60 text-foreground/60 rounded-full text-xs hover:bg-card/70 hover:text-foreground transition-all font-medium border border-border/80"
                >
                  <X className="w-3.5 h-3.5" />
                  取消
                </button>
              </>
            ) : (
              <>
                <button
                  onClick={() => setSelectMode(true)}
                  disabled={searchedGenerations.length === 0}
                  className="flex items-center gap-1.5 px-4 py-1.5 bg-card/65 text-foreground/75 border border-border/80 hover:border-border rounded-full text-xs hover:text-foreground hover:bg-card transition-all font-medium"
                >
                  <CheckSquare className="w-3.5 h-3.5" />
                  选择
                </button>
                <button
                  onClick={() => setShowDeleteConfirm({type: 'all'})}
                  hidden={!!searchQuery || filter !== 'all'}
                  disabled={!!searchQuery || filter !== 'all' || completedGenerations.length === 0 || deleting}
                  className="hidden sm:flex items-center gap-1.5 px-3 py-1.5 bg-red-500/10 border border-red-500/20 text-red-400 rounded-full text-xs hover:bg-red-500/20 transition-all disabled:opacity-50 font-medium"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  一键清理
                </button>
              </>
            )}
          </div>
        </div>

        {/* Search & Sort Bar */}
        <div className="shrink-0 flex items-center gap-3 mb-4 w-full">
          <div className="relative min-w-0 flex-1">
            <span className="absolute inset-y-0 left-3 flex items-center pointer-events-none text-foreground/35">
              <svg className="w-4 h-4" fill="none" stroke="currentColor" strokeWidth="2" viewBox="0 0 24 24" xmlns="http://www.w3.org/2000/svg">
                <path strokeLinecap="round" strokeLinejoin="round" d="M21 21l-6-6m2-5a7 7 0 11-14 0 7 7 0 0114 0z" />
              </svg>
            </span>
            <input
              type="text"
              placeholder="搜索作品..."
              value={searchQuery}
              maxLength={128}
              aria-label="搜索作品"
              onChange={e => { setSelectedIds(new Set()); setSearchQuery(e.target.value); }}
              className="app-field !pl-10"
            />
          </div>
          <div className="w-[120px] shrink-0 select-none">
            <CustomSelect
              label="历史记录排序"
              value={sortOrder}
              options={historySortOptions}
              onValueChange={value => setSortOrder(value as typeof sortOrder)}
              className="h-[46px] rounded-[13px] px-3"
            />
          </div>
        </div>

        {/* Main Content Area */}
        <div className="app-panel flex-1 min-h-0 overflow-hidden flex flex-col">
          <div className="flex-1 min-h-0 overflow-y-auto p-4 sm:p-5">
            {failed && !loading && <button className="app-secondary mb-3" onClick={() => void loadHistory(1, false, true, undefined, true)}>获取记录失败，点击重试</button>}
            {loading && !searchedGenerations.length && !filteredTasks.length ? (
              <div className="space-y-3">
                {Array.from({ length: 4 }).map((_, i) => (
                  <div key={i} className="w-full flex gap-4 p-4 bg-card/20 border border-border/50 rounded-2xl animate-pulse">
                    <div className="w-20 h-20 sm:w-24 sm:h-24 bg-card/60 rounded-xl shrink-0" />
                    <div className="flex-1 min-w-0 space-y-3 py-1">
                      <div className="h-4 bg-card/60 rounded w-1/3" />
                      <div className="h-3 bg-card/60 rounded w-1/4" />
                      <div className="h-2 bg-card/60 rounded w-1/2" />
                    </div>
                  </div>
                ))}
              </div>
            ) : searchedGenerations.length === 0 && filteredTasks.length === 0 ? (
              <EmptyState icon={<History className="w-16 h-16" />} title={searchQuery ? '没有匹配的作品' : '暂无历史记录'} description={searchQuery ? '试试其他提示词或模型名称' : '创作的作品会显示在这里'} />
            ) : (
              <HistoryMediaList
                tasks={filteredTasks}
                generations={searchedGenerations}
                resolveTaskBadge={resolveTaskBadge}
                resolveGenerationBadge={resolveGenerationBadge}
                selectedIds={selectedIds}
                selectMode={selectMode}
                onSelect={toggleSelect}
                onView={view}
                onDownload={downloadFile}
                onDelete={(id) => {
                  setShowDeleteConfirm({type: 'single', id});
                }}
              />
            )}
          </div>
          
          {/* 加载更多按钮 */}
          {hasMore && (
            <div className="shrink-0 p-4 border-t border-border/70 flex items-center justify-center">
              <button
                onClick={() => {
                  const nextPage = page + 1;
                  loadHistory(nextPage, true, false, historyMediaKind);
                }}
                disabled={loading || loadingMore || !!failed || query !== searchQuery.trim()}
                className="px-4 py-2 rounded-lg bg-card/60 border border-border/70 text-foreground/70 text-sm hover:text-foreground hover:border-border transition disabled:opacity-50"
              >
                {loadingMore ? (
                  <span className="flex items-center gap-2">
                    <Loader2 className="w-4 h-4 animate-spin" />
                    加载中...
                  </span>
                ) : (
                  '加载更多'
                )}
              </button>
            </div>
          )}
        </div>
      </div>

      {/* Lightbox */}
      {selected && (
        <FullscreenViewer
          generation={selected}
          badge={resolveGenerationBadge(selected)}
          isVideo={isVideoType(selected)}
          onClose={() => setSelectedId(null)}
          onDownload={downloadFile}
        />
      )}

      {/* 删除确认弹窗 */}
      {showDeleteConfirm && (() => {
        const isErrors = showDeleteConfirm.id === 'errors';

        let title: string;
        let message: string;
        let confirmLabel: string;
        let variant: 'danger' | 'warning' | 'default';

        if (isErrors) {
          title = '确认清空失败记录';
          message = `确定要清空所有 ${failedGenerations.length} 条失败记录吗？`;
          confirmLabel = '确认清空';
          variant = 'warning';
        } else if (showDeleteConfirm.type === 'single') {
          title = '确认删除';
          message = '确定要删除这个作品吗？此操作无法撤销。';
          confirmLabel = '确认删除';
          variant = 'danger';
        } else if (showDeleteConfirm.type === 'batch') {
          title = '确认删除';
          message = `确定要删除选中的 ${selectedIds.size} 个作品吗？`;
          confirmLabel = '确认删除';
          variant = 'danger';
        } else {
          title = '确认清理';
          message = '将清理全部图片和视频记录，包括失败和已取消的任务。进行中的任务会保留，清理后无法撤销。';
          confirmLabel = '确认清理';
          variant = 'danger';
        }

        const handleConfirm = () => {
          if (isErrors) {
            handleDeleteFailed();
          } else if (showDeleteConfirm.type === 'single' && showDeleteConfirm.id) {
            handleDeleteMedia('single', showDeleteConfirm.id);
          } else if (showDeleteConfirm.type === 'batch') {
            handleDeleteMedia('batch');
          } else {
            handleDeleteMedia('all');
          }
        };

        return (
          <ConfirmDialog
            open={true}
            onClose={() => setShowDeleteConfirm(null)}
            onConfirm={handleConfirm}
            title={title}
            message={message}
            confirmLabel={confirmLabel}
            variant={variant}
            loading={deleting}
          />
        );
      })()}
    </>
  );
}
