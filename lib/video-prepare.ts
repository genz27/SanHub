import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { H3_MAX_BODY_BYTES } from './minimax-limits';
import { MAX_VIDEO_INPUT_BYTES, type VideoLimits } from './video-references';
import { canTrimVideo, PREVIEW_TOLERANCE_MS, type VideoTrim } from './video-trim';
import { readVideo, VideoInputError, type VideoSource } from './video-upload';

const run = promisify(execFile);
const maxPixels = 4096 * 2304;
const busy = () => new VideoInputError('参考视频处理繁忙，请稍后重试');
const waiting: Array<() => void> = [];
let running = 0;

async function acquire(signal?: AbortSignal) {
  signal?.throwIfAborted();
  if (running < 2) {
    running++;
    return;
  }
  if (waiting.length >= 6) throw busy();
  await new Promise<void>((resolve, reject) => {
    const cancel = () => {
      waiting.splice(waiting.indexOf(start), 1);
      clearTimeout(timer);
      signal?.removeEventListener('abort', cancel);
      reject(signal?.reason ?? busy());
    };
    const start = () => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', cancel);
      resolve();
    };
    const timer = setTimeout(cancel, 30000);
    signal?.addEventListener('abort', cancel, { once: true });
    waiting.push(start);
  });
}

// A forced demuxer and disabled data references prevent an uploaded movie from
// opening playlists, other local files or remote resources.
const inputOptions = [
  '-v', 'error', '-max_alloc', '134217728', '-threads', '1', '-max_pixels', String(maxPixels),
  '-max_streams', '12', '-probesize', '8388608', '-analyzeduration', '5000000',
  '-protocol_whitelist', 'file', '-format_whitelist', 'mov', '-f', 'mov',
  '-enable_drefs', '0', '-use_absolute_path', '0',
];

async function mediaTool(program: string, args: string[], timeout: number, signal?: AbortSignal) {
  signal?.throwIfAborted();
  const process = run(program, args, {
    timeout, windowsHide: true, killSignal: 'SIGKILL', maxBuffer: 64 * 1024, shell: false,
  });
  // Wait for process exit before removing open files, including on Windows.
  const stop = () => process.child.kill('SIGKILL');
  signal?.addEventListener('abort', stop, { once: true });
  try {
    return (await process).stdout;
  } catch (error) {
    signal?.throwIfAborted();
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') throw new VideoInputError('服务器视频处理工具不可用');
    throw new VideoInputError('无法处理参考视频，请检查 MP4 / MOV 文件是否完整，或重新选择较短片段');
  } finally {
    signal?.removeEventListener('abort', stop);
  }
}

type Track = {
  codec_type: string; width: number; height: number; duration: string; start_time?: string;
  sample_aspect_ratio?: string; avg_frame_rate?: string; side_data_list?: { rotation?: number }[];
};

function ratio(value: string | undefined, fallback: number) {
  const [a, b] = (value || '').split(/[/:]/).map(Number);
  return a > 0 && b > 0 && Number.isFinite(a / b) ? a / b : fallback;
}

async function inspect(path: string, signal?: AbortSignal) {
  const output = await mediaTool(process.env.FFPROBE_PATH || 'ffprobe', [
    ...inputOptions, '-show_entries',
    'stream=codec_type,width,height,avg_frame_rate,sample_aspect_ratio,duration,start_time:stream_side_data=rotation:format=duration,start_time',
    '-of', 'json', path,
  ], 8000, signal);
  const info: { streams: Track[]; format: { duration?: string; start_time?: string } } = JSON.parse(output);
  const video = info.streams.filter(item => item.codec_type === 'video');
  const audio = info.streams.filter(item => item.codec_type === 'audio');
  if (video.length !== 1 || audio.length > 4) throw new VideoInputError('请上传含一条视频轨道、至多四条音轨的文件');
  const [track] = video;
  const { width, height } = track;
  const seconds = Number(track.duration);
  if (!(width > 0 && height > 0 && width * height <= maxPixels && Math.max(width, height) <= 8192) ||
      !Number.isFinite(seconds) || seconds <= 0) throw new VideoInputError('无法识别参考视频时长或分辨率过高');
  const rotation = track.side_data_list?.find(item => item.rotation != null)?.rotation || 0;
  const rotated = Math.abs(rotation) % 180 === 90;
  const displayWidth = width * ratio(track.sample_aspect_ratio, 1);
  const aspect = rotated ? height / displayWidth : displayWidth / height;
  const fps = Math.round(ratio(track.avg_frame_rate, 30));
  const container = Number(info.format.duration);
  const start = Number(info.format.start_time || 0);
  const audioEnds = audio.map(item => Number(item.duration) + Number(item.start_time || 0) - start);
  const end = Math.max(seconds, ...audioEnds);
  if (!Number.isFinite(end) || !Number.isFinite(container)) throw new VideoInputError('无法确认参考视频或音轨时长');
  return { seconds, end, container, aspect, short: Math.min(displayWidth, height), fps, audio: audio.length };
}

function dimensions(limits: VideoLimits, aspect: number, short: number) {
  if (limits.minimax) {
    const factor = Math.min(2.5, Math.max(aspect, 1 / aspect));
    const smaller = Math.max(256, Math.floor(Math.min(short, 1080, 1920 / factor) / 2) * 2);
    const larger = Math.floor(smaller * factor / 2) * 2;
    return aspect >= 1 ? [larger, smaller] : [smaller, larger];
  }
  // Minimise the fraction of empty canvas, symmetrically for both orientations.
  const distance = ([w, h]: number[]) => Math.abs(Math.log((w / h) / aspect));
  return limits.sizes!.map(size => size.split('x').map(Number))
    .reduce((best, current) => distance(current) < distance(best) ? current : best);
}

async function convert(
  folder: string, bytes: Buffer, limits: VideoLimits, trim?: VideoTrim | null, signal?: AbortSignal
) {
  const input = join(folder, 'source.mov');
  const output = join(folder, 'prepared.mp4');
  await writeFile(input, bytes, { flag: 'wx', mode: 0o600, signal });
  const source = await inspect(input, signal);
  const seconds = trim ? trim.durationMs / 1000 : source.seconds;
  if (seconds < limits.minSeconds || seconds > limits.maxSeconds) {
    throw new VideoInputError('参考视频时长须为 ' + limits.minSeconds + '–' + limits.maxSeconds + ' 秒，请重新选段');
  }
  // Browsers report the container duration. Allow only a short, real audio
  // tail at the selected boundary, never an arbitrary out-of-range seek.
  const endMs = Math.round(Math.min(source.end * 1000, source.seconds * 1000 + PREVIEW_TOLERANCE_MS));
  if (trim && trim.startMs + trim.durationMs > endMs) throw new VideoInputError('所选片段超出参考视频时长');
  if (!trim && Math.max(source.end, source.container) * 1000 > limits.maxSeconds * 1000 + PREVIEW_TOLERANCE_MS) {
    throw new VideoInputError('参考视频时长超限，请手动选择片段');
  }
  const fps = limits.minimax ? Math.min(60, Math.max(24, source.fps)) : 24;
  // Rounding every selection up could push a full set of clips past the total limit.
  const frames = trim ? Math.floor(trim.durationMs * fps / 1000) : Math.round(seconds * fps);
  const [width, height] = dimensions(limits, source.aspect, source.short);
  const fitW = Math.max(2, Math.round(Math.min(width, height * source.aspect) / 2) * 2);
  const fitH = Math.max(2, Math.round(Math.min(height, width / source.aspect) / 2) * 2);
  const filter = [
    'fps=' + fps + ':start_time=0', 'tpad=stop_mode=clone:stop_duration=0.1', 'trim=end_frame=' + frames,
    'scale=' + fitW + ':' + fitH, 'setsar=1', 'pad=' + width + ':' + height + ':(ow-iw)/2:(oh-ih)/2:black',
  ].join(',');
  const maxBytes = Math.min(limits.maxBytes, limits.maxVideoBytes ?? limits.maxBytes);
  await mediaTool(process.env.FFMPEG_PATH || 'ffmpeg', [
    '-nostdin', '-xerror', '-filter_threads', '1', ...inputOptions,
    ...(trim ? ['-ss', (trim.startMs / 1000).toFixed(3)] : []), '-i', input,
    '-map', '0:v:0', '-map', '0:a?', '-map_metadata', '-1', '-map_chapters', '-1',
    '-t', String(trim ? frames / fps : limits.maxSeconds), '-fs', String(maxBytes),
    '-vf', filter, '-pix_fmt', 'yuv420p', '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '20',
    '-maxrate', '9M', '-bufsize', '12M', '-threads', '1', '-c:a', 'aac', '-ac', '2', '-b:a', '128k',
    '-movflags', '+faststart', '-n', output,
  ], 60000, signal);
  if ((await stat(output)).size > maxBytes) throw new VideoInputError('参考视频转换后仍然过大，请缩短片段');
  if (source.audio && (await inspect(output, signal)).audio !== source.audio) {
    throw new VideoInputError('无法保留参考视频音轨，请检查选段');
  }
  const buffer = await readFile(output, { signal });
  const result = await readVideo({ type: 'video/mp4', buffer, size: buffer.length }, limits, true);
  if (Math.abs(result.seconds * fps - frames) > 0.01) throw new VideoInputError('参考视频转换不完整，请重新选段');
  return result;
}

export async function prepareReferenceVideo(
  file: VideoSource, limits: VideoLimits, trim?: VideoTrim | null, signal?: AbortSignal, inputBytes = file.size
) {
  signal?.throwIfAborted();
  if (!canTrimVideo(limits)) {
    if (trim) throw new VideoInputError('当前模型不支持参考视频选段');
    return readVideo(file, limits);
  }
  if (!file.size || file.size > Math.min(MAX_VIDEO_INPUT_BYTES, limits.maxBytes) ||
      !['video/mp4', 'video/quicktime'].includes(file.type)) throw new VideoInputError('请检查参考视频格式和大小');
  if (trim && (!Number.isSafeInteger(trim.startMs) || trim.startMs < 0 || !Number.isSafeInteger(trim.durationMs) ||
      trim.durationMs < limits.minSeconds * 1000 || trim.durationMs > limits.maxSeconds * 1000)) {
    throw new VideoInputError('参考视频选段无效');
  }
  // H3 limits the full JSON body, including base64 images and audio. Leave room for the envelope.
  const needsCompression = limits.minimax && inputBytes >= H3_MAX_BODY_BYTES * 3 / 4 - 1024 * 1024;
  if (!trim && !needsCompression) {
    try {
      const original = await readVideo(file, limits, true);
      signal?.throwIfAborted();
      return original;
    } catch (error) {
      signal?.throwIfAborted();
      if (!(error instanceof VideoInputError)) throw new VideoInputError('参考视频容器无效，请检查 MP4 / MOV 文件');
      // A supported source may need geometry, codec or frame rate conversion.
    }
  }
  await acquire(signal);
  let folder: string | undefined;
  try {
    signal?.throwIfAborted();
    const bytes = 'buffer' in file ? file.buffer : Buffer.from(await file.arrayBuffer());
    if (file.size !== bytes.length) throw new VideoInputError('参考视频大小不匹配');
    folder = await mkdtemp(join(tmpdir(), 'sanhub-video-'));
    return await convert(folder, bytes, limits, trim, signal);
  } finally {
    try {
      if (folder) await rm(folder, { recursive: true, force: true, maxRetries: 3 });
    } finally {
      const next = waiting.shift();
      if (next) next();
      else running--;
    }
  }
}

// Stored originals come first. Process serially to keep one request from occupying every encoder.
export async function prepareVideoReferences(
  videos: VideoSource[], limits: VideoLimits, inputBytes: number, trims: (VideoTrim | null)[], signal?: AbortSignal
) {
  const clips = [];
  let bytes = inputBytes - videos.reduce((sum, file) => sum + file.size, 0);
  for (const video of videos) {
    const clip = await prepareReferenceVideo(video, limits, trims[clips.length], signal, inputBytes);
    bytes += Buffer.byteLength(clip.file.data, 'base64');
    if (bytes > limits.maxBytes) throw new VideoInputError('处理后的参考素材合计超过上传上限，请缩短选段');
    clips.push(clip);
  }
  return { clips, bytes };
}
