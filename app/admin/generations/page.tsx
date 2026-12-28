'use client';

import { useCallback, useEffect, useState } from 'react';
import { useSession } from 'next-auth/react';
import { Download, Eye, History, Loader2, Trash2 } from 'lucide-react';
import { useMediaLinks } from '@/lib/use-media-links';
import { downloadAsset } from '@/lib/download';
import type { GenerationParams } from '@/types';
import { formatDate } from '@/lib/utils';
import { generationTypeLabel } from '@/lib/generation-type-label';
import { toast } from '@/components/ui/toaster';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { PaginationControls } from '@/components/admin/pagination';
import { Modal } from '@/components/ui/modal';
import { GenerationReferenceImages } from '@/components/generator/generation-reference-images';
import {
  AdminEmpty,
  AdminGhostButton,
  AdminHeader,
  useListRequest,
  AdminPanel,
  AdminPill,
  AdminSearchInput,
  AdminSelect,
  AdminTable,
  AdminTd,
  AdminTh,
  AdminToolbar,
} from '@/components/admin/admin-chrome';

const GENERATIONS_PAGE_SIZE = 50;

interface GenerationRecord {
  id: string;
  userId: string;
  userEmail: string;
  userName: string;
  type: string;
  params?: GenerationParams;
  prompt: string;
  resultUrl: string;
  cost: number;
  status: string;
  errorMessage?: string;
  balanceRefunded?: boolean;
  createdAt: number;
}

const TYPE_OPTIONS = [
  { value: '', label: '全部类型' },
  { value: 'sora-video', label: '视频' },
  { value: 'image', label: '图像' },
];

const STATUS_OPTIONS = [
  { value: '', label: '全部状态' },
  { value: 'completed', label: '已完成' },
  { value: 'pending', label: '等待中' },
  { value: 'processing', label: '处理中' },
  { value: 'failed', label: '失败' },
  { value: 'cancelled', label: '已取消' },
];

function getRecordTypeLabel(record: GenerationRecord): string {
  return generationTypeLabel(record);
}

function statusTone(status: string): 'success' | 'warning' | 'info' | 'danger' | 'neutral' {
  if (status === 'completed') return 'success';
  if (status === 'pending') return 'warning';
  if (status === 'processing') return 'info';
  if (status === 'failed') return 'danger';
  return 'neutral';
}

function costLabel(record: GenerationRecord) {
  if (record.balanceRefunded) return '已退回 ' + record.cost;
  return record.cost ? '-' + record.cost : '0';
}

function statusLabel(status: string): string {
  const labels: Record<string, string> = {
    completed: '完成',
    pending: '等待',
    processing: '处理中',
    failed: '失败',
    cancelled: '取消',
  };
  return labels[status] || status;
}

export default function GenerationsPage() {
  const { data } = useSession();
  return <GenerationRecords key={data?.user.id} />;
}

function GenerationRecords() {
  const [rows, setRecords] = useState<GenerationRecord[]>([]);
  const { items: records } = useMediaLinks(rows);
  const [loading, setLoading] = useState(true);
  const [fetching, setFetching] = useState(false);
  const [page, setPage] = useState(1);
  const [total, setTotal] = useState(0);
  const [search, setSearch] = useState('');
  const [typeFilter, setTypeFilter] = useState('');
  const [statusFilter, setStatusFilter] = useState('');
  const [confirmDialogOpen, setConfirmDialogOpen] = useState(false);
  const [pendingDeleteId, setPendingDeleteId] = useState<string | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const selected = records.find(item => item.id === selectedId);

  const latest = useListRequest();
  const loadRecords = useCallback(async (nextPage = 1) => {
    latest.current?.abort();
    const controller = new AbortController();
    latest.current = controller;
    const { signal } = controller;
    try {
      setFetching(true);

      const params = new URLSearchParams();
      params.set('page', String(nextPage));
      params.set('limit', String(GENERATIONS_PAGE_SIZE));
      if (typeFilter) params.set('type', typeFilter);
      if (statusFilter) params.set('status', statusFilter);
      if (search.trim()) params.set('q', search.trim());

      const res = await fetch(`/api/admin/generations?${params.toString()}`, { signal });
      if (res.ok) {
        const data = await res.json();
        if (signal.aborted) return;
        setRecords(data.data || []);
        setPage(data.page || nextPage);
        setTotal(data.total || 0);
      } else {
        const data = await res.json().catch(() => ({}));
        if (signal.aborted) return;
        toast({ title: '加载失败', description: data.error || '无法获取生成记录', variant: 'destructive' });
      }
    } catch (err) {
      if (signal.aborted) return;
      toast({ title: '加载失败', description: err instanceof Error ? err.message : '无法获取生成记录', variant: 'destructive' });
    } finally {
      if (!signal.aborted) {
        setLoading(false);
        setFetching(false);
      }
    }
  }, [latest, search, statusFilter, typeFilter]);

  useEffect(() => {
    const handle = setTimeout(() => {
      void loadRecords(1);
    }, 300);
    const current = latest;
    return () => { clearTimeout(handle); current.current?.abort(); };
  }, [latest, loadRecords, search, statusFilter, typeFilter]);

  const confirmDelete = async () => {
    if (!pendingDeleteId) return;
    setConfirmDialogOpen(false);

    try {
      const res = await fetch('/api/admin/generations', {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: pendingDeleteId }),
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok && data.success === true) {
        toast({ title: '记录已删除' });
        if (selectedId === pendingDeleteId) setSelectedId(null);
        setRecords(current => current.filter(item => item.id !== pendingDeleteId));
        const nextPage = records.length === 1 && page > 1 ? page - 1 : page;
        void loadRecords(nextPage);
      } else {
        toast({ title: '删除失败', description: data.error || '无法删除记录', variant: 'destructive' });
      }
    } catch (err) {
      toast({ title: '删除失败', description: err instanceof Error ? err.message : '无法删除记录', variant: 'destructive' });
    } finally {
      setPendingDeleteId(null);
    }
  };

  if (loading) {
    return (
      <div className="space-y-6">
        <AdminHeader title="生成记录" subtitle="Generations" description="管理所有用户的生成历史" />
        <div className="flex h-48 items-center justify-center">
          <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-5">
      <AdminHeader title="生成记录" subtitle="Generations" description={`共 ${total} 条`} />

      <AdminToolbar>
        <AdminSearchInput
          value={search}
          onChange={setSearch}
          placeholder="搜索用户或提示词"
          trailing={fetching ? <Loader2 className="h-3.5 w-3.5 animate-spin text-muted-foreground" /> : null}
        />
        <AdminSelect label="生成类型" value={typeFilter} options={TYPE_OPTIONS} onValueChange={setTypeFilter} />
        <AdminSelect label="生成状态" value={statusFilter} options={STATUS_OPTIONS} onValueChange={setStatusFilter} />
      </AdminToolbar>

      <AdminPanel>
        {records.length === 0 ? (
          <AdminEmpty
            icon={<History className="h-8 w-8" />}
            title="暂无记录"
            description="调整筛选条件后再试。"
          />
        ) : (
          <AdminTable minWidth="960px">
            <thead>
              <tr>
                <AdminTh>时间</AdminTh>
                <AdminTh>用户</AdminTh>
                <AdminTh>类型</AdminTh>
                <AdminTh>提示词</AdminTh>
                <AdminTh>状态</AdminTh>
                <AdminTh align="right">积分</AdminTh>
                <AdminTh align="right">操作</AdminTh>
              </tr>
            </thead>
            <tbody>
              {records.map((record) => (
                <tr
                  key={record.id}
                  className="cursor-pointer hover:bg-accent/50"
                  onClick={() => setSelectedId(record.id)}
                >
                  <AdminTd>
                    <span className="whitespace-nowrap text-muted-foreground">
                      {formatDate(record.createdAt)}
                    </span>
                  </AdminTd>
                  <AdminTd>
                    <div className="min-w-0">
                      <p className="truncate font-medium text-foreground">{record.userName || '-'}</p>
                      <p className="truncate text-xs text-muted-foreground">{record.userEmail}</p>
                    </div>
                  </AdminTd>
                  <AdminTd>
                    <AdminPill>{getRecordTypeLabel(record)}</AdminPill>
                  </AdminTd>
                  <AdminTd>
                    <p className="max-w-[320px] truncate text-muted-foreground" title={record.prompt}>
                      {record.prompt || '-'}
                    </p>
                  </AdminTd>
                  <AdminTd>
                    <AdminPill tone={statusTone(record.status)}>{statusLabel(record.status)}</AdminPill>
                    {record.status === 'failed' && record.errorMessage && (
                      <p className="mt-1 max-w-52 truncate text-xs text-red-400" title={record.errorMessage}>
                        {record.errorMessage.split('\n')[0]}
                      </p>
                    )}
                  </AdminTd>
                  <AdminTd align="right">
                    <span className="text-muted-foreground">{costLabel(record)}</span>
                  </AdminTd>
                  <AdminTd align="right">
                    <div className="flex justify-end gap-2" onClick={(event) => event.stopPropagation()}>
                      {record.resultUrl && (
                        <AdminGhostButton
                          title="查看结果"
                          onClick={() => window.open(record.resultUrl, '_blank', 'noopener,noreferrer')}
                        >
                          <Eye className="h-3.5 w-3.5" />
                          查看
                        </AdminGhostButton>
                      )}
                      <AdminGhostButton
                        danger
                        title="删除"
                        onClick={() => {
                          setPendingDeleteId(record.id);
                          setConfirmDialogOpen(true);
                        }}
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </AdminGhostButton>
                    </div>
                  </AdminTd>
                </tr>
              ))}
            </tbody>
          </AdminTable>
        )}
      </AdminPanel>

      {total > 0 && (
        <PaginationControls
          page={page}
          pageSize={GENERATIONS_PAGE_SIZE}
          total={total}
          onPageChange={(nextPage) => void loadRecords(nextPage)}
          loading={fetching}
        />
      )}

      <Modal
        open={!!selected}
        onClose={() => setSelectedId(null)}
        title="生成详情"
        size="lg"
      >
        {selected && (
          <div className="space-y-4 text-sm">
            <div className="grid gap-3 sm:grid-cols-2">
              <div>
                <p className="text-xs text-muted-foreground">用户</p>
                <p className="mt-1">{selected.userName || '-'}</p>
                <p className="text-xs text-muted-foreground">{selected.userEmail}</p>
              </div>
              <div>
                <p className="text-xs text-muted-foreground">时间</p>
                <p className="mt-1">{formatDate(selected.createdAt)}</p>
              </div>
              <div>
                <p className="text-xs text-muted-foreground">类型</p>
                <p className="mt-1">{getRecordTypeLabel(selected)}</p>
              </div>
              <div>
                <p className="text-xs text-muted-foreground">状态 / 积分</p>
                <p className="mt-1">
                  {statusLabel(selected.status)} · {costLabel(selected)}
                </p>
              </div>
            </div>
            {selected.status === 'failed' && (
              <div className="rounded-xl border border-red-500/20 bg-red-500/5 p-3">
                <p className="text-xs font-medium text-red-400">错误详情</p>
                <p className="mt-2 whitespace-pre-wrap [overflow-wrap:anywhere]">{selected.errorMessage || '未记录失败原因'}</p>
                <p className="mt-2 break-all text-xs text-muted-foreground">任务编号 {selected.id}</p>
              </div>
            )}
            <div>
              <p className="text-xs text-muted-foreground">提示词</p>
              <p className="mt-2 whitespace-pre-wrap rounded-md border border-border bg-background p-3 text-foreground">
                {selected.prompt || '-'}
              </p>
            </div>
            <div className="text-xs text-muted-foreground">
              参考图 {selected.params?.imageCount || 0} 张 · 参考视频 {selected.params?.videoCount || 0} 段
            </div>
            <GenerationReferenceImages generation={selected} />
            <div className="flex flex-wrap gap-2">
              {selected.resultUrl && <>
                <AdminGhostButton
                  onClick={() => window.open(selected.resultUrl, '_blank', 'noopener,noreferrer')}
                >
                  <Eye className="h-3.5 w-3.5" />
                  打开结果
                </AdminGhostButton>
                <AdminGhostButton onClick={() => {
                  const extension = selected.type.includes('video') ? 'mp4' : 'png';
                  void downloadAsset(selected.resultUrl, `sanhub-${selected.id}.${extension}`, selected.params?.downloadUrl)
                    .catch(() => toast({ title: '下载失败', variant: 'destructive' }));
                }}>
                  <Download className="h-3.5 w-3.5" />
                  下载
                </AdminGhostButton>
              </>}
              <AdminGhostButton
                danger
                onClick={() => {
                  setPendingDeleteId(selected.id);
                  setConfirmDialogOpen(true);
                }}
              >
                <Trash2 className="h-3.5 w-3.5" />
                删除
              </AdminGhostButton>
            </div>
          </div>
        )}
      </Modal>

      <ConfirmDialog
        open={confirmDialogOpen}
        onClose={() => setConfirmDialogOpen(false)}
        onConfirm={() => void confirmDelete()}
        title="确认删除"
        message="确定删除此记录？"
        confirmLabel="删除"
        variant="danger"
      />
    </div>
  );
}
