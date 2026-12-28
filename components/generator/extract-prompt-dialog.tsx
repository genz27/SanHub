'use client';
/* eslint-disable @next/next/no-img-element */

import { useCallback, useEffect, useRef, useState } from 'react';
import { Copy, Loader2, ScanText, Upload, X } from 'lucide-react';
import { requestExtractedPrompt, type ExtractionMedia } from '@/lib/extract-prompt';
import { prepareExtraction, type ExtractionSource } from '@/lib/extract-prompt-media';

const primary = 'rounded-lg bg-foreground px-4 py-2 text-sm font-medium text-background disabled:opacity-50';
const secondary = 'inline-flex items-center justify-center gap-2 rounded-lg border px-3 py-2 text-sm hover:bg-muted disabled:opacity-50';

export default function ExtractPromptDialog({ source, onClose, onUse }: {
  source?: ExtractionSource | File;
  onClose: () => void;
  onUse: (text: string, kind: ExtractionMedia['kind']) => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const picker = useRef<HTMLInputElement>(null);
  const initial = useRef(source);
  const current = useRef<AbortController>();
  const [media, setMedia] = useState<ExtractionMedia>();
  const [phase, setPhase] = useState<'idle' | 'reading' | 'sending'>('idle');
  const [result, setResult] = useState<string>();
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState('');
  const sending = phase === 'sending';

  const load = useCallback(async (item: ExtractionSource | File) => {
    current.current?.abort();
    const controller = new AbortController();
    current.current = controller;
    setPhase('reading');
    setError('');
    setResult(undefined);
    setCopied(false);
    setMedia(undefined);
    try {
      const prepared = await prepareExtraction(item, controller.signal);
      if (!controller.signal.aborted) setMedia(prepared);
    } catch (cause) {
      if (!controller.signal.aborted) setError(cause instanceof Error && cause.name === 'Error'
        ? cause.message : '无法读取画面，请下载后从本地选择素材');
    } finally {
      if (!controller.signal.aborted) {
        current.current = undefined;
        setPhase('idle');
      }
    }
  }, []);

  useEffect(() => {
    const element = dialog.current!;
    const item = initial.current;
    if (item && !(item instanceof File) && item.kind === 'video') {
      const src = new URL(item.url, document.baseURI).href;
      document.querySelectorAll<HTMLVideoElement>('video[controls]').forEach(player => {
        if (player.currentSrc === src) player.pause();
      });
    }
    element.showModal();
    if (item) void load(item);
    return () => {
      current.current?.abort();
      element.close();
    };
  }, [load]);

  async function submit() {
    if (!media || phase !== 'idle' || current.current) return;
    const controller = new AbortController();
    current.current = controller;
    setPhase('sending');
    setError('');
    try {
      const { prompt } = await requestExtractedPrompt(media, controller.signal);
      if (!controller.signal.aborted) setResult(prompt);
    } catch (cause) {
      if (!controller.signal.aborted) setError(cause instanceof Error && cause.name === 'Error'
        ? cause.message : '连接中断，未自动重发请求');
    } finally {
      if (!controller.signal.aborted) {
        current.current = undefined;
        setPhase('idle');
      }
    }
  }

  async function copy() {
    try {
      await navigator.clipboard.writeText(result!.trim());
      setCopied(true);
    } catch {
      setError('复制失败，请选中文字手动复制');
    }
  }

  return (
    <dialog ref={dialog} aria-labelledby="extract-title" onCancel={onClose}
      onKeyDown={e => e.stopPropagation()} onClick={e => e.stopPropagation()}
      onPaste={event => {
        event.stopPropagation();
        const file = event.clipboardData.files[0];
        if (file && !sending) { event.preventDefault(); void load(file); }
      }}
      onDragOver={event => event.preventDefault()} onDrop={event => {
        event.preventDefault();
        event.stopPropagation();
        const file = event.dataTransfer.files[0];
        if (file && !sending) void load(file);
      }}
      className="m-auto max-h-[88dvh] w-[min(32rem,92vw)] max-w-none space-y-4 overflow-y-auto overscroll-contain rounded-2xl border bg-card p-4 text-left text-foreground shadow-2xl backdrop:bg-black/75 sm:p-6">
      <header className="flex items-center justify-between gap-2">
        <h2 id="extract-title" className="flex items-center gap-2 text-base font-medium">
          <ScanText className="size-5" />反推提示词
        </h2>
        <button className="rounded-lg p-2 hover:bg-muted" type="button" aria-label="关闭反推" onClick={onClose}><X className="size-4" /></button>
      </header>
      <input ref={picker} type="file" className="hidden" accept="image/png,image/jpeg,image/webp,video/*"
        onChange={e => {
          const file = e.target.files?.[0];
          e.target.value = '';
          if (file) void load(file);
        }} />
      {!media && <button type="button" className="flex min-h-40 w-full flex-col items-center justify-center gap-2 rounded-xl border border-dashed text-sm hover:bg-muted/50"
        onClick={() => picker.current?.click()}>
        {phase === 'reading' ? <><Loader2 className="size-5 animate-spin" />正在提取画面…</> :
          <><Upload className="size-5" />选择、拖入或粘贴图片或视频
            <span className="text-xs text-muted-foreground">JPG、PNG、WebP 或浏览器可播放的视频 · ≤ 100 MB</span></>}
      </button>}
      {media && <>
        <div className={media.kind === 'video' ? 'grid grid-cols-3 gap-1.5' : ''}>
          {media.frames.map((src, i) => <img key={i} src={src} alt={media.kind === 'video' ? '画面 ' + (i + 1) : '待反推图片'}
            className={'w-full rounded-lg bg-black/50 object-contain ' + (media.kind === 'video' ? 'aspect-[4/3]' : 'h-44')} />)}
        </div>
        <div className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
          <span>{media.kind === 'video' ? media.seconds + ' 秒 · 已选取 ' + media.frames.length + ' 帧 · 不含声音' : '图片已等比压缩'}</span>
          <button type="button" className="shrink-0 rounded-lg border px-2 py-1 hover:bg-muted" disabled={sending}
            onClick={() => picker.current?.click()}>更换素材</button>
        </div>
      </>}
      {result === undefined
        ? <p className="text-xs leading-5 text-muted-foreground">开始后会将压缩画面发送至语言模型分析，生成可编辑的中文提示词。免费，不会自动生图或生成视频。</p>
        : <textarea aria-label="反推结果" className="min-h-36 w-full resize-y rounded-xl border bg-background/60 p-3 text-sm leading-6"
            value={result} onChange={e => { setResult(e.target.value); setCopied(false); }} />}
      {error && <p role="alert" className="whitespace-pre-wrap break-words text-sm text-red-400">{error}</p>}
      <footer className="flex flex-wrap items-center justify-end gap-2">
        {result === undefined ? <>
          <button type="button" onClick={onClose} className={secondary}>取消</button>
          <button type="button" disabled={!media || sending} className={primary} onClick={() => void submit()}>
            {sending ? '反推中…' : '开始反推'}
          </button>
        </> : <>
          <button type="button" disabled={!result.trim()} className={secondary} onClick={() => void copy()}>
            <Copy className="size-4" />{copied ? '已复制' : '复制'}
          </button>
          <button type="button" disabled={!result.trim()} className={primary} onClick={() => onUse(result.trim(), media!.kind)}>
            追加到提示词
          </button>
        </>}
      </footer>
    </dialog>
  );
}
