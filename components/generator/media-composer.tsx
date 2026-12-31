'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useSession } from 'next-auth/react';
import { Film, ImageIcon, Loader2, Sparkles } from 'lucide-react';
import { submissionIntent, submitStudioGeneration, type SubmissionIntent } from '@/lib/generation-submit';
import { canTrimVideo, clipDurationError, clipSeconds, encodeVideoTrims, type VideoTrim } from '@/lib/video-trim';
import { buildReusableImageReferenceFromId } from '@/lib/generation-reference';
import { resolveImageTarget, type ResolutionMap } from '@/lib/image-target';
import {
  imageInputMaxBytes, imagePixelLimits, imageQualities, imageReferenceLimit,
  imageReferenceMaxBytes, imageVideoLimits, usesApproximateImageSize, validImagePixels,
} from '@/lib/image-capabilities';
import { providers, type MediaKind } from '@/lib/media-providers';
import {
  H3_MAX_ASSETS, H3_MAX_AUDIOS, H3_MAX_AUDIO_BYTES, H3_MAX_AUDIO_SECONDS, H3_MAX_BODY_BYTES, H3_MODEL, minimaxSize, type MinimaxFrameMode,
} from '@/lib/minimax-limits';
import { meaiccProfile } from '@/lib/meaicc-models';
import {
  editTier, formatUploadLimit, meaiccFrameModes, MUSE_VIDEO_SIZES, referenceError, videoOutputOptions,
  videoPromptError, videoRatio, videoReferenceLimits, videoSizeError, type VideoLimits,
} from '@/lib/video-references';
import type { PendingGenerationTask } from '@/lib/generation-state';
import type { VideoDuration } from '@/types';
import { CustomSelect } from '@/components/ui/select-custom';
import { toast } from '@/components/ui/toaster';
import { GenerationAdvancedPanel } from './generation-advanced-panel';
import { InlineToggle } from './inline-toggle';
import { ExtractPromptButton, usePromptSuggestion } from './prompt-tools';
import { OptionChipGroup } from './option-chip-group';
import { ReferenceImageInput, type ReferenceImageItem } from './reference-image-input';
import { ReferenceVideoInput, type Clip, type ClipMetadata } from './reference-video-input';
import { ReferenceAudioInput } from './reference-audio-input';

export type Choice = {
  kind: MediaKind;
  id: string; name: string; apiModel?: string; provider: string; description?: string; highlight?: boolean;
  ratios: { label: string; value: string }[]; defaultRatio: string;
  durations?: VideoDuration[]; defaultDuration?: string; sizes?: string[]; defaultSize?: string;
  resolutions?: ResolutionMap; qualityOptions?: string[]; multiple?: boolean;
  reference: boolean; videoReference: boolean; required?: boolean; cost?: number; allowEmpty?: boolean;
};

const qualityNames: Record<string, string> = {
  auto: '自动', low: '低', medium: '中', high: '高', xhigh: '超高', max: '最高',
};

const frameModes: { value: MinimaxFrameMode; label: string }[] = [
  { value: 'reference', label: '参考素材' },
  { value: 'first_frame', label: '首帧' },
  { value: 'last_frame', label: '尾帧' },
  { value: 'first_last', label: '首尾帧' },
];

function frameInputError(mode: MinimaxFrameMode, imageCount: number, otherCount: number) {
  if (mode === 'reference') return;
  if (otherCount) return '首尾帧不能与参考视频或音频混用，请移除它们或切回参考素材';
  if (mode === 'first_last') {
    if (imageCount !== 2) return '请按首帧、尾帧顺序选择两张图片';
  } else if (imageCount !== 1) {
    return mode === 'first_frame' ? '请选择一张首帧图片' : '请选择一张尾帧图片';
  }
}

function OutputChoice({ label, value, options, onChange }: {
  label: string; value: string; options: { value: string; label: string }[]; onChange: (value: string) => void;
}) {
  if (options.length <= 4) return <OptionChipGroup {...{ label, value, options, onChange }} />;
  return <div className="inline-flex min-w-0 items-center gap-1.5 text-[11px] text-muted-foreground">
    <span className="shrink-0">{label}</span>
    <CustomSelect compact label={label} value={value} onValueChange={onChange} className="max-w-32"
      options={options.map(option => {
        if (!/^\d+:\d+$/.test(option.value)) return option;
        const [w, h] = option.value.split(':').map(Number);
        const scale = 16 / Math.max(w, h);
        return { ...option, icon: <span className="rounded-[2px] border border-current"
          style={{ width: w * scale, height: h * scale }} /> };
      })} />
  </div>;
}

function useUploads<T extends { file: File; preview: string }>() {
  const [items, setItems] = useState<T[]>([]);
  const active = useRef<T[]>([]);
  const replace = useCallback((next: T[]) => {
    for (const item of active.current) {
      if (!next.some(candidate => candidate.preview === item.preview)) URL.revokeObjectURL(item.preview);
    }
    active.current = next;
    setItems(next);
  }, []);
  useEffect(() => () => active.current.forEach(item => URL.revokeObjectURL(item.preview)), []);
  return { items, replace, remove: (index: number) => replace(items.filter((_, i) => i !== index)) };
}

const modelKey = (model: Choice) => model.kind + ':' + model.id;

export function Composer({ selected, models, referenceId, referenceVideoId, sourceImageUrl, sourceVideoUrl,
  onSubmit, onSelect, onClearReference }: {
  selected?: Choice; models: Choice[]; referenceId: string | null; referenceVideoId: string | null;
  sourceImageUrl?: string; sourceVideoUrl?: string;
  onSubmit: (task: PendingGenerationTask) => void;
  onSelect: (model: Choice) => void; onClearReference: (source?: MediaKind) => void;
}) {
  const textarea = useRef<HTMLTextAreaElement>(null);
  const [metadata, setMetadata] = useState<ClipMetadata>();
  const source = metadata?.id === referenceVideoId ? metadata : undefined;
  const updateSource = useCallback((next: ClipMetadata) => {
    setMetadata(previous => {
      if (previous?.id !== next.id || !next.seconds) return next;
      if (previous.seconds === next.seconds && previous.width === next.width && previous.height === next.height) return previous;
      return { ...next, trim: previous.trim };
    });
  }, []);
  useEffect(() => {
    if (!referenceVideoId) {
      setMetadata(undefined);
      return;
    }
    if (source || !sourceVideoUrl) return;
    const timeout = setTimeout(() => setMetadata({ id: referenceVideoId, seconds: 0, width: 0, height: 0 }), 30000);
    return () => clearTimeout(timeout);
  }, [referenceVideoId, sourceVideoUrl, source]);
  const [prompt, setPrompt] = useState('');
  const [ratio, setRatio] = useState(selected?.defaultRatio);
  const [durationChoice, setDuration] = useState(selected?.defaultDuration);
  const [resolutionChoice, setResolution] = useState('');
  const [pixels, setPixels] = useState(['1024', '1024']);
  const [size, setSize] = useState(selected?.defaultSize);
  const [quality, setQuality] = useState('');
  const [chosenMode, setFrameMode] = useState<MinimaxFrameMode>('reference');
  const [generateAudio, setGenerateAudio] = useState(true);
  const [keep, setKeep] = useState(false);
  const [phase, setPhase] = useState<'idle' | 'submitting' | 'checking'>('idle');
  const unconfirmed = useRef<SubmissionIntent>();
  const [reading, setReading] = useState(false);
  const locked = useRef(false);
  const { data: session } = useSession();
  const images = useUploads<ReferenceImageItem>();
  const clips = useUploads<Clip>();
  const audios = useUploads<Clip>();
  const video = selected?.kind === 'video';
  const provider = selected?.provider || '';
  const model = selected?.apiModel || '';
  const h3 = video && provider === 'minimax' && model === H3_MODEL;
  const profile = video && provider === 'meaicc' ? meaiccProfile(model) : undefined;
  const meaicc = !!profile;
  const maxAudios = h3 ? H3_MAX_AUDIOS : profile?.audios ?? 0;
  const supportsFrames = h3 || meaicc;
  const promptBytes = useMemo(() => h3 ? new TextEncoder().encode(prompt.trim()).byteLength : 0, [h3, prompt]);
  const audioItems = supportsFrames ? audios.items : [];
  const audioCount = audioItems.length;
  const reference = referenceId ? buildReusableImageReferenceFromId(referenceId, '', sourceImageUrl || '') : null;
  const imageCount = images.items.length + Number(!!reference);
  const frameMode = profile?.pairOnly ? (imageCount ? 'first_last' : 'reference') : chosenMode;
  const frameOnly = supportsFrames && frameMode !== 'reference';
  const frameCount = frameMode === 'first_last' ? 2 : 1;
  const frameLabel = (index: number) => index >= frameCount ? '多余图片' : frameMode === 'last_frame' || index === 1 ? '尾帧' : '首帧';
  const clipCount = clips.items.length + Number(!!referenceVideoId);
  const canTag = (meaicc && !frameOnly) || (provider === 'meta' && (model.startsWith('muse-video-2.') || model === 'muse-image-2.0'));
  const imageTag = (n: number) => (meaicc ? '图' : '@Image') + n;
  const videoTag = (n: number) => (meaicc ? '视频' : '@Video') + n;
  const hasMedia = imageCount + clipCount + audioCount > 0;
  const frameError = supportsFrames && frameInputError(frameMode, imageCount, clipCount + audioCount);
  const output = video ? videoOutputOptions(provider, model, durationChoice, imageCount, clipCount, supportsFrames ? frameMode : undefined) : undefined;
  // A long selection must not hide the shorter resolution tier. Only offer
  // resolutions with at least one priced duration.
  const resolutions = profile ? Object.keys(profile.outputs).filter(key =>
    selected?.durations?.some(d => parseInt(d.value, 10) <= profile.outputs[key])) : output?.resolutions ?? [];
  const resolution = resolutions.includes(resolutionChoice) ? resolutionChoice : output?.defaultResolution;
  const maxSeconds = profile && resolution ? profile.outputs[resolution] : undefined;
  const durations = (selected?.durations || []).filter(d => {
    const seconds = parseInt(d.value, 10);
    return (!output?.known || output.seconds.includes(seconds)) && (!maxSeconds || seconds <= maxSeconds);
  });
  const duration = durations.find(d => d.value === durationChoice)?.value ??
    durations.find(d => d.value === output?.defaultDuration)?.value ?? durations[0]?.value;
  const limits: VideoLimits | undefined = video ? videoReferenceLimits(provider, model, duration) : imageVideoLimits(provider, model);
  const adjustable = limits && canTrimVideo(limits);
  const orderedClips = source ? [source, ...clips.items] : clips.items;
  const editing = limits?.edit && clipCount > 0;
  const editSeconds = referenceVideoId ? source?.seconds : clips.items[0]?.seconds;
  const tier = editing ? editTier(durations, editSeconds || 0) : durations.find(d => d.value === duration);
  const incompatible = (imageCount > 0 && !selected?.reference) || (clipCount > 0 && !selected?.videoReference) ||
    (audioCount > 0 && !maxAudios);
  const linkError = referenceId && !sourceImageUrl
    ? (sourceImageUrl === undefined ? '正在读取参考图…' : '参考图不可用，请移除后重新选择')
    : referenceVideoId && !sourceVideoUrl
      ? (sourceVideoUrl === undefined ? '正在读取参考视频…' : '参考视频不可用，请移除后重新选择') : '';
  const sourceError = linkError || (!incompatible && limits && (
    referenceVideoId && !source ? '正在读取参考视频…'
      : clipCount > limits.videos ? '当前设置最多支持 ' + limits.videos + ' 段参考视频'
        : clipDurationError(limits, orderedClips) ||
          (source && !adjustable && videoSizeError(limits, source.width, source.height))
  ));
  const cost = tier?.cost ?? selected?.cost;
  const maxImages = frameOnly ? frameCount : video && limits ? limits.images : imageReferenceLimit(provider, model, selected?.multiple);
  const inheritRatio = frameOnly || output?.inheritRatio || (!video && provider === 'xai' && imageCount === 1);
  const pixelLimits = !video && imagePixelLimits(provider, model);
  const custom = pixelLimits && ratio === 'custom';
  const auto = !video && ratio === 'auto' && (provider === 'meta' || provider === 'openai-compatible');
  const requestedPixels = pixels.join('x');
  const validPixels = !custom || validImagePixels(provider, model, requestedPixels);
  const ratios = (selected?.ratios || []).filter(r => !output?.known || output.ratios.includes(videoRatio(r.value)));
  const ratioOptions = [...ratios];
  if (h3 && !frameOnly && output?.ratios.includes('adaptive') && !ratios.some(r => r.value === 'adaptive')) {
    ratioOptions.push({ value: 'adaptive', label: '自适应' });
  }
  if (!video && validImagePixels(provider, model, 'auto') && !ratios.some(r => r.value === 'auto')) {
    ratioOptions.push({ value: 'auto', label: '自动' });
  }
  if (pixelLimits) ratioOptions.push({ value: 'custom', label: '自定义像素' });
  const selectedRatio = h3 && !ratioOptions.some(item => item.value === ratio)
    ? ratioOptions.find(item => item.value === selected?.defaultRatio)?.value ?? ratioOptions[0]?.value : ratio;
  const actualRatio = h3 && frameOnly ? 'adaptive' : inheritRatio || custom || auto ? undefined : selectedRatio;
  const dimensions = h3 && actualRatio && resolution ? minimaxSize(videoRatio(actualRatio), resolution) : video
    ? limits?.fps && actualRatio ? MUSE_VIDEO_SIZES[videoRatio(actualRatio)] : undefined
    : actualRatio && model !== 'muse-image-1.0' ? resolveImageTarget(model, selected?.resolutions, actualRatio, size).size : undefined;
  const qualityOptions = video ? [] : imageQualities(provider, model)
    .filter(q => !selected?.qualityOptions?.length || selected.qualityOptions.includes(q))
    .map(value => ({ value, label: qualityNames[value] || value }));
  const options = useMemo(() => models.map(m => ({
    value: modelKey(m), textValue: m.name,
    icon: m.kind === 'image' ? <ImageIcon size={16} /> : <Film size={16} />,
    label: (m.kind === 'image' ? '图片' : '视频') + ' · ' + m.name, description: m.description || providers[m.provider]?.label, highlight: m.highlight,
  })), [models]);
  const busy = phase !== 'idle' || reading;
  const appendPrompt = useCallback((text: string) => {
    setPrompt(current => current ? current + '\n' + text : text);
    requestAnimationFrame(() => textarea.current?.focus());
  }, []);
  usePromptSuggestion(appendPrompt, busy);

  function clearMedia() {
    images.replace([]);
    clips.replace([]);
    if (supportsFrames) audios.replace([]);
    if (referenceId || referenceVideoId) onClearReference();
  }

  function changeTrim(index: number, trim?: VideoTrim) {
    if (busy || !adjustable) return;
    if (index === -1) {
      if (source) setMetadata({ ...source, trim });
      return;
    }
    clips.replace(clips.items.map((clip, i) => i === index ? { ...clip, trim } : clip));
  }

  function choose(id: string) {
    const model = models.find(m => modelKey(m) === id);
    if (!model || model === selected) return;
    if ((imageCount && !model.reference) || (clipCount && !model.videoReference)) {
      toast({ title: '目标模型不支持已选素材，请先移除不兼容的参考图或视频' });
      return;
    }
    if (model.provider === 'meaicc' && audioCount > (meaiccProfile(model.apiModel ?? '')?.audios ?? 0)) {
      toast({ title: '已选音频超过目标模型的限制，请先移除音频' });
      return;
    }
    if (audioCount && !['minimax', 'meaicc'].includes(model.provider)) {
      toast({ title: '参考音频已保留，当前选择的模型不会使用音频' });
    }
    onSelect(model);
  }

  // A gallery action can also change models. Only reset model-dependent controls.
  const selectedKey = selected && modelKey(selected);
  const [settingsKey, setSettingsKey] = useState(selectedKey);
  if (settingsKey !== selectedKey) {
    setSettingsKey(selectedKey);
    setRatio(selected?.defaultRatio);
    setSize(selected?.defaultSize);
    setDuration(selected?.defaultDuration);
    setQuality('');
    setResolution('');
    setFrameMode('reference');
    setGenerateAudio(true);
    setPixels(['1024', '1024']);
  }

  function insertTag(tag: string) {
    const input = textarea.current;
    if (!input) return;
    const start = input.selectionStart;
    const end = input.selectionEnd;
    const insertion = tag + ' ';
    setPrompt(prompt.slice(0, start) + insertion + prompt.slice(end));
    requestAnimationFrame(() => {
      input.focus();
      input.setSelectionRange(start + insertion.length, start + insertion.length);
    });
  }

  function checkMedia(files: File[], videos: Clip[], nextDuration = duration, audio = audioItems) {
    if (!selected) return false;
    const count = files.length + Number(!!reference);
    const settings: VideoLimits | undefined = video ? videoReferenceLimits(provider, model, nextDuration) : limits;
    const attachments = [...files, ...videos.map(clip => clip.file), ...audio.map(item => item.file)];
    const bytes = attachments.reduce((n, f) => n + f.size, 0);
    const imageBytes = imageReferenceMaxBytes(provider, model);
    const total = settings?.maxBytes ?? imageInputMaxBytes(provider, model);
    const prepare = settings && canTrimVideo(settings);
    const clipLimit = !prepare && settings?.maxVideoBytes;
    const supported = video && settings && !frameOnly ? settings.images : maxImages;
    const seconds = videos.map(clipSeconds);
    if (source) seconds.unshift(clipSeconds(source));
    let message;
    if (incompatible) message = '该模型不支持已选素材，请切换模型或清除素材';
    else if (frameOnly && (videos.length || referenceVideoId || audio.length)) message = '首尾帧不能与参考视频或音频混用';
    else if (count > supported) message = '当前设置最多支持 ' + supported + ' 张参考图';
    else if (audio.length > maxAudios) message = '当前设置最多支持 ' + maxAudios + ' 段参考音频';
    else if (profile?.maxMotionSeconds && seconds.reduce((sum, s) => sum + s, 0) +
      audio.reduce((sum, item) => sum + item.seconds, 0) > profile.maxMotionSeconds) {
      message = '参考视频和音频合计不能超过 ' + profile.maxMotionSeconds + ' 秒';
    } else if (h3 && count + videos.length + Number(!!referenceVideoId) + audio.length > H3_MAX_ASSETS) {
      message = '参考图、视频和音频合计最多 12 个';
    } else if (h3 && audio.some(item => item.seconds < 2 || item.file.size > H3_MAX_AUDIO_BYTES)) {
      message = 'H3 参考音频每段须为 2–15 秒且不超过 15 MiB';
    } else if (h3 && audio.reduce((sum, item) => sum + item.seconds, 0) > H3_MAX_AUDIO_SECONDS) {
      message = '参考音频合计不能超过 15 秒';
    } else if (provider === 'vertex' && model.startsWith('veo-') && files.some(f => f.type === 'image/webp')) {
      message = 'Veo 参考图请使用 JPEG 或 PNG';
    } else if (files.some(f => !f.size || f.size > imageBytes || !['image/jpeg', 'image/png', 'image/webp'].includes(f.type))) {
      message = '请使用 ' + imageBytes / 1048576 + ' MiB 以内的 JPG、PNG 或 WebP 图片';
    } else if (bytes > total) {
      message = '本站上传限制为合计 ' + formatUploadLimit(total);
    } else if (clipLimit && videos.some(c => c.file.size > clipLimit)) {
      message = '每段参考视频不能超过 ' + formatUploadLimit(clipLimit);
    } else if (h3 && [...files, ...audio.map(item => item.file)]
      .reduce((sum, file) => sum + 4 * Math.ceil(file.size / 3), promptBytes) >= H3_MAX_BODY_BYTES) {
      message = '素材转为 Base64 后请求超过 64 MiB，请压缩素材';
    } else if (settings && seconds.length > settings.videos) {
      message = '当前设置最多支持 ' + settings.videos + ' 段参考视频';
    } else if (settings && !prepare && referenceError(settings, count, seconds, bytes)) {
      message = settings.edit ? '编辑视频不能同时使用图片' : '请检查当前时长支持的视频数量与总时长';
    } else if (settings?.edit && seconds.length && !editTier(durations, seconds[0])) {
      message = '视频超出了已配置的时长档位';
    }
    if (message) toast({ title: message, variant: 'destructive' });
    return !message;
  }

  async function submit() {
    if (locked.current || busy || !selected) return;
    if (!prompt.trim() && (h3 || !selected.allowEmpty)) return toast({ title: '请先输入提示词' });
    if (frameError) return toast({ title: frameError });
    if (sourceError) return toast({ title: sourceError });
    if (selected.required && !hasMedia) return toast({ title: '请添加参考素材' });
    const promptError = video && videoPromptError(provider, model, prompt.trim(), imageCount, clipCount);
    if (promptError) return toast({ title: promptError, variant: 'destructive' });
    if (video && !tier) return toast({ title: '当前组合没有可用的时长档位' });
    if (!validPixels) return toast({ title: '请检查像素尺寸与宽高比' });
    const uploads = images.items.map(item => item.file);
    if (!checkMedia(uploads, clips.items)) return;
    if (navigator.onLine === false) return toast({ title: '网络已断开，输入已保留', description: '请在联网后提交。' });
    locked.current = true;
    setPhase('submitting');
    try {
      const options = {
        modelId: selected.id, prompt: prompt.trim(), aspectRatio: actualRatio,
        duration: tier?.value, resolution: resolution || undefined, imageSize: custom ? undefined : size,
        size: custom ? requestedPixels : auto ? 'auto' : undefined,
        quality: quality || undefined, referenceImageUrl: reference?.sourceUrl,
        referenceVideoId: referenceVideoId || undefined,
        referenceVideoTrims: encodeVideoTrims(orderedClips),
        expectedImageCount: String(imageCount), expectedVideoCount: String(clipCount),
        ...(supportsFrames ? { frameMode, expectedAudioCount: String(audioCount) } : {}),
        ...(h3 ? { generateAudio } : {}),
      };
      const userId = session?.user?.id;
      const intent = submissionIntent(unconfirmed.current, JSON.stringify([userId, selected.kind, options]),
        [...uploads, ...clips.items.map(clip => clip.file), ...audioItems.map(item => item.file)]);
      const fields = { ...options, clientRequestId: intent.id };
      let body: string | FormData;
      if (clips.items.length || uploads.length || audioCount) {
        const form = new FormData();
        for (const [key, value] of Object.entries(fields)) if (value != null) form.set(key, String(value));
        for (const file of uploads) form.append('files', file);
        for (const clip of clips.items) form.append('referenceVideos', clip.file);
        for (const item of audioItems) form.append('referenceAudios', item.file);
        body = form;
      } else {
        body = JSON.stringify(fields);
      }
      // A proxy error can arrive after admission. Keep the key for unchanged manual retries.
      unconfirmed.current = intent;
      const result = await submitStudioGeneration(selected.kind, body, intent.id, userId, () => setPhase('checking'));
      if (!result) {
        toast({ title: '暂未确认提交结果', description: '输入已保留。请先查看生成结果，原样重试会沿用本次请求编号。' });
        return;
      }
      unconfirmed.current = undefined;
      const failed = result.status === 'failed' || result.status === 'cancelled';
      onSubmit({ id: result.id, prompt, type: result.type, model: selected.apiModel,
        createdAt: Date.now(), status: failed ? 'failed' : 'pending', errorMessage: result.errorMessage });
      if (failed) throw new Error(result.errorMessage || '任务未完成，请查看生成结果');
      if (!keep) {
        setPrompt('');
        clearMedia();
      }
      toast({ title: '已提交' + (video ? '视频' : '图片') + '生成任务',
        description: hasMedia ? '参考图 ' + imageCount + ' 张 · 参考视频 ' + clipCount + ' 段' +
          (audioCount ? ' · 参考音频 ' + audioCount + ' 段' : '') : undefined });
    } catch (error) {
      toast({ title: error instanceof Error ? error.message : '提交失败', variant: 'destructive' });
    } finally {
      locked.current = false;
      setPhase('idle');
    }
  }

  return (
    <section className="surface order-2 mt-3 shrink-0 overflow-visible">
      {!selected ? (
        <div className="flex flex-wrap items-center gap-3 p-4 text-sm text-muted-foreground">
          暂无可用模型
          {session?.user.role === 'admin' && <>
            <a href="/admin/image-channels" className="text-foreground underline underline-offset-4">配置图片模型</a>
            <a href="/admin/video-channels" className="text-foreground underline underline-offset-4">配置视频模型</a>
          </>}
        </div>
      ) : (
      <fieldset className="min-w-0 space-y-2 p-2 min-[361px]:space-y-2.5 min-[361px]:p-3 disabled:opacity-60" disabled={busy}>
        <div className="flex flex-wrap items-center gap-2">
          <div className="min-w-0 flex-1 sm:max-w-xs">
            <CustomSelect value={modelKey(selected)} options={options} disabled={busy} placeholder="选择模型"
              label="选择模型" className="rounded-lg py-1.5 text-xs" onValueChange={choose} />
          </div>
          <ExtractPromptButton source={sourceImageUrl ? { url: sourceImageUrl, kind: 'image' }
            : images.items[0]?.file ?? (sourceVideoUrl ? { url: sourceVideoUrl, kind: 'video' } : clips.items[0]?.file)} />
          {limits && (meaicc || (selected.videoReference && limits.videos > 0)) && <details key={modelKey(selected)} className="max-lg:contents lg:relative text-[11px] text-muted-foreground">
            <summary className="cursor-pointer select-none py-1.5 hover:text-foreground">素材要求</summary>
            <div className="max-lg:basis-full space-y-1.5 rounded-xl border bg-card p-3 text-xs leading-5 lg:absolute lg:left-0 lg:bottom-full lg:z-30 lg:mb-2 lg:w-64 lg:max-h-[40dvh] lg:overflow-y-auto lg:shadow-xl">
              {profile?.pairOnly ? <p>支持文生视频或首尾帧。第一张图为首帧，第二张为尾帧。</p> : meaicc ? <>
                <p className="text-foreground">点击素材编号可插入提示词。复用作品排在同类上传素材之前。</p>
                <p>首帧模式使用一张图，首尾帧模式按顺序选两张图。</p>
                <p>参考图最多 {limits.images} 张 JPG / PNG / WebP。</p>
                <p>{limits.videos ? '最多 ' + limits.videos + ' 段 MP4 / MOV。' : '不支持参考视频。'}
                  {maxAudios ? '最多 ' + maxAudios + ' 段 MP3 / WAV。' : '不支持参考音频。'}</p>
                {profile?.maxMotionSeconds && <p>视频和音频合计不超过 {profile.maxMotionSeconds} 秒。</p>}
              </> : h3 ? <>
                <p className="text-foreground">参考图最多 9 张，视频和音频各最多 3 段，合计最多 12 个素材。</p>
                <p>首帧、尾帧各 1 张，可单独使用，不能和参考素材混用。复用作品排在同类上传素材之前。</p>
                <p>JPG、PNG、WebP，单图 ≤ 10 MiB，每边 256–5760 像素，宽高比 0.4–2.5。</p>
                <p>MP4 / MOV，长视频可选段。每段 2–15 秒，视频合计最多 15 秒。自动适配尺寸、方向和帧率。</p>
                <p>MP3 / WAV，每段 ≤ 15 MiB、2–15 秒，音频合计最多 15 秒。</p>
                <p>处理后的视频每段 ≤ 50 MiB。上游请求含 Base64 最多 64 MiB，素材较大时请缩短选段。</p>
              </> : <>
                <p className="text-foreground">最多 {maxImages} 张图、{limits.videos} 段视频</p>
                {limits.fps ? <>
                  <p>MP4 / MOV，支持 1080p 原片。每段至少 4 秒，视频合计最多 30 秒。长视频可选段。</p>
                  <p>自动校正方向，等比适配模型尺寸和 24 fps。处理后每段最多 50 MiB。</p>
                  <p>输出越长，可用的参考图数量可能越少。</p>
                  <p>可用 @Image1、@Video1 指定素材，区分大小写。复用作品排在同类上传素材之前，未标注的素材也会发送。</p>
                </> : <p>{limits.edit ? '编辑视频不能同时使用图片，沿用原片时长和比例。' : video ? '每段最多 ' + limits.maxSeconds + ' 秒。' : '视频合计建议不超过 ' + limits.maxTotalSeconds / 60 + ' 分钟，受模型上下文限制。'}</p>}
                {provider === 'xai' && <p>单图作为首帧，多图可用 &lt;IMAGE_0&gt;、&lt;IMAGE_1&gt; 依次引用。</p>}
              </>}
              <p className="border-t pt-1.5">本站上传限制 · 合计 ≤ {formatUploadLimit(limits.maxBytes)}</p>
            </div>
          </details>}
        </div>
        {profile?.pairOnly && <p className="text-xs text-muted-foreground">文生视频，或按首帧、尾帧顺序上传两张图</p>}
        {supportsFrames && !profile?.pairOnly && <div className="flex flex-wrap items-center gap-2">
          <OptionChipGroup label="模式" value={frameMode}
            options={meaicc ? frameModes.filter(item => meaiccFrameModes.some(mode => mode === item.value)) : frameModes}
            onChange={value => {
              if (value !== 'reference' && (clipCount || audioCount)) {
                toast({ title: '请先移除参考视频和音频，再使用首尾帧' });
                return;
              }
              setFrameMode(value);
            }} />
          {h3 && <InlineToggle label="生成声音" checked={generateAudio} onCheckedChange={setGenerateAudio} />}
        </div>}
        {incompatible && <button type="button" className="text-xs text-amber-200" onClick={clearMedia}>
          当前模型不支持已选素材，点击清除素材
        </button>}
        {sourceError && <span role="status" className="block text-xs text-muted-foreground">{sourceError}</span>}
        {frameError && <span role="status" className="block text-xs text-muted-foreground">{frameError}</span>}
        <div className="flex flex-col gap-2.5 sm:flex-row sm:gap-3">
          {(selected.reference || selected.videoReference || supportsFrames) && (
            <div className="flex flex-wrap items-start gap-3 sm:max-w-[45%]">
              {selected.reference && (!editing || imageCount > 0) && (
                reference && !sourceImageUrl ? (
                  <button type="button" className="h-[68px] w-[84px] rounded-lg border text-xs"
                    onClick={() => onClearReference('image')}>移除来源图片</button>
                ) : <ReferenceImageInput externalReference={reference}
                  images={canTag || frameOnly ? images.items.map((item, i) => ({
                    ...item, label: frameOnly ? frameLabel(i + Number(!!reference)) : imageTag(i + 1 + Number(!!reference)),
                  })) : images.items}
                  emptyLabel={profile?.pairOnly || (frameOnly && frameCount === 2) ? '首尾帧' : frameOnly ? frameLabel(0) : '参考图'}
                  externalBadge={frameOnly ? frameLabel(0) : canTag ? imageTag(1) : '生成结果'}
                  maxImages={supportsFrames ? maxImages : undefined}
                  onClearExternalReference={() => onClearReference('image')} onRemoveImage={images.remove}
                  listenForPaste={!busy} onAddFiles={files => {
                    if (busy || !checkMedia([...images.items.map(i => i.file), ...files], clips.items)) return false;
                    images.replace([...images.items, ...files.map(file => ({ file, preview: URL.createObjectURL(file) }))]);
                  }} />
              )}
              {selected.videoReference && limits && (clipCount > 0 || (!frameOnly && (!limits.edit || !imageCount))) && (
                <ReferenceVideoInput disabled={busy} sourceId={referenceVideoId} sourceUrl={sourceVideoUrl}
                  source={source} onMetadata={updateSource} onTrim={changeTrim}
                  onClearSource={() => { setMetadata(undefined); onClearReference('video'); }}
                  clips={clips.items} limits={frameOnly ? { ...limits, videos: 0 } : limits} onRemove={clips.remove} onBusy={setReading}
                  onAdd={items => {
                    const next = [...clips.items, ...items];
                    if (!checkMedia(images.items.map(i => i.file), next)) return false;
                    clips.replace(next);
                    return true;
                  }} />
              )}
              {maxAudios > 0 && !frameOnly && <ReferenceAudioInput key={modelKey(selected)} h3={h3} maxAudios={maxAudios} items={audioItems} onRemove={audios.remove} onBusy={setReading}
                onAdd={next => {
                  if (!checkMedia(images.items.map(i => i.file), clips.items, duration, next)) return false;
                  audios.replace(next);
                  return true;
                }} />}
            </div>
          )}
          <div className="relative min-w-0 flex-1">
            <textarea ref={textarea} value={prompt} aria-label="提示词" aria-invalid={promptBytes > 100000}
              maxLength={video && !h3 && !limits?.fps ? 20000 : undefined}
              onChange={e => setPrompt(e.target.value)}
              placeholder={h3 ? '描述画面、镜头变化和声音…' : video ? '描述视频动态，可点击素材编号插入提示词...' : '描述你想要生成的图像...'}
              className="block max-h-[200px] h-[68px] min-h-[64px] w-full resize-none overflow-y-auto rounded-lg border border-border/70 bg-input/70 px-3 py-2 pb-5 text-sm text-foreground focus:border-border focus:outline-none focus:ring-2 focus:ring-ring/30" />
            <div className="pointer-events-none absolute bottom-1.5 right-2 select-none text-xs text-foreground/40">
              {h3 ? <span className={promptBytes > 100000 ? 'text-red-400' : undefined}>{promptBytes} / 100000 字节（UTF-8）</span>
                : <>{limits?.fps ? Array.from(prompt).length : prompt.length}{video && (limits?.fps ? ' / 32000' : ' / 20000')}</>}
            </div>
          </div>
        </div>
        {hasMedia && <div className="flex items-center gap-2 overflow-x-auto whitespace-nowrap text-[11px] text-muted-foreground">
          <span role="status" aria-label={`参考图 ${imageCount} 张，参考视频 ${clipCount} 段` + (supportsFrames ? `，参考音频 ${audioCount} 段` : '')}>
            <span className="sm:hidden">图 {imageCount} · 视频 {clipCount}{supportsFrames && ' · 音频 ' + audioCount}</span>
            <span className="hidden sm:inline">参考图 {imageCount} 张 · 参考视频 {clipCount} 段{supportsFrames && ' · 参考音频 ' + audioCount + ' 段'}</span>
          </span>
          {canTag && Array.from({ length: imageCount + clipCount + audioCount }, (_, i) => {
            const tag = i < imageCount ? imageTag(i + 1) : i < imageCount + clipCount
              ? videoTag(i - imageCount + 1) : '音频' + (i - imageCount - clipCount + 1);
            return <button type="button" key={tag} onClick={() => insertTag(tag)} title="插入提示词"
              className="rounded-md border px-1.5 py-1 font-mono hover:bg-muted hover:text-foreground">{tag}</button>;
          })}
        </div>}
        {editing && <p className="text-[11px] text-muted-foreground">沿用原片比例与时长，按覆盖原片时长的最小档位计费</p>}
        <div className="flex flex-wrap items-center gap-x-2 gap-y-2 min-[361px]:gap-x-3">
          {inheritRatio && !editing && <span className="text-xs text-muted-foreground">{meaicc ? '由模型决定比例' : frameOnly ? '比例自适应 · 沿用' + frameLabel(0) : '沿用参考图比例'}</span>}
          {!inheritRatio && <OutputChoice label="比例" value={selectedRatio || ''} onChange={setRatio} options={ratioOptions} />}
          {pixelLimits && custom && <div className="flex flex-wrap items-center gap-1.5 text-xs">
            {pixels.map((value, i) => <label key={i} className="flex items-center gap-1 text-muted-foreground">
              {i ? '高' : '宽'}
              <input type="number" min={pixelLimits.multiple} max={pixelLimits.maxEdge} step={pixelLimits.multiple}
                aria-label={i ? '高度' : '宽度'} aria-invalid={!validPixels} value={value}
                onChange={event => setPixels(pixels.map((v, k) => k === i ? event.target.value : v))}
                className="h-7 w-[76px] rounded-md border bg-card px-1.5 text-foreground aria-invalid:border-red-400" />
            </label>)}
            <span className={validPixels ? 'text-muted-foreground' : 'text-red-400'}>
              {pixelLimits.multiple > 1 ? '边长为 ' + pixelLimits.multiple + ' 的倍数，' : ''}
              {pixelLimits.maxEdge && '最长边 ' + pixelLimits.maxEdge + '，'}宽高比 ≤ {pixelLimits.maxRatio}:1，
              {provider === 'meta' && '每边向上取整到 16 倍数后'}总像素 {pixelLimits.minPixels}–{pixelLimits.maxPixels}
            </span>
          </div>}
          {!custom && !!selected.sizes?.length && <OutputChoice label="尺寸" value={size || ''} onChange={setSize}
            options={selected.sizes.map(s => ({ value: s, label: s }))} />}
          {video && !editing && <OutputChoice label="时长" value={duration || ''} options={durations}
            onChange={value => {
              if (checkMedia(images.items.map(i => i.file), clips.items, value)) {
                setDuration(value);
                if (!h3 && !meaicc) setResolution('');
              }
            }} />}
          {resolutions.length > 1 && <OutputChoice label="分辨率" value={resolution || ''}
            onChange={value => {
              if (profile && duration && parseInt(duration, 10) > profile.outputs[value]) {
                const eligible = durations.filter(d => parseInt(d.value, 10) <= profile.outputs[value]);
                const next = eligible.sort((a, b) => parseInt(b.value, 10) - parseInt(a.value, 10))[0];
                if (!next) return;
                setDuration(next.value);
              }
              setResolution(value);
            }} options={resolutions.map(value => ({
              value, label: profile ? value + ' · ≤' + profile.outputs[value] + 's' : value === '4k' ? '4K' : value,
            }))} />}
          {h3 && actualRatio === 'adaptive' && <span className="text-xs text-muted-foreground">短边 {resolution === '2K' ? 1440 : 768}px</span>}
          {(dimensions || resolutions.length === 1) && <span className="rounded-md border px-2 py-1 font-mono text-[11px] text-muted-foreground">
            {!video && usesApproximateImageSize(provider, model) && (!size || size === '1K') && '请求尺寸 '}
            {dimensions?.replace('x', '×') || resolution}
          </span>}
          {cost != null && <span className="whitespace-nowrap text-xs text-muted-foreground">{cost} 积分</span>}
          <GenerationAdvancedPanel>
            {!!qualityOptions.length && <OutputChoice label="质量" value={quality || 'auto'} onChange={setQuality} options={qualityOptions} />}
            <InlineToggle checked={keep} onCheckedChange={setKeep} label="保留输入" />
          </GenerationAdvancedPanel>
          <button type="button" onClick={() => void submit()} disabled={!selected || busy || incompatible || !!sourceError || !!frameError || promptBytes > 100000 || !validPixels || (video && !tier)}
            className="ml-auto inline-flex h-9 items-center justify-center gap-2 rounded-lg bg-foreground px-5 text-sm font-medium text-background hover:opacity-90 disabled:opacity-50">
            {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Sparkles className="h-4 w-4" />}
            {phase === 'checking' ? '正在核对…' : phase === 'submitting' ? '提交中...' : reading ? '读取中...' : '立即生成'}
          </button>
        </div>
      </fieldset>)}
    </section>
  );
}
