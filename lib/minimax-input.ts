import { H3_MAX_AUDIO_BYTES, H3_MAX_AUDIO_SECONDS, H3_MAX_AUDIOS } from './minimax-limits';
import { MAX_VIDEO_INPUT_BYTES } from './video-references';
import { meaiccProfile } from './meaicc-models';
import { VideoInputError, type VideoSource } from './video-upload';

const mpeg1 = [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320];
const mpeg2 = [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160];

function invalid(): never {
  throw new VideoInputError('无法读取参考音频，请上传有效的 MP3 或 WAV 文件');
}

// Skip an optional Xing/Info metadata frame. A LAME tag also records samples
// for encoder delay and padding, which matter at the 2 s and 15 s boundaries.
function xingTrim(frame: Buffer, version: number) {
  const mono = frame[3] >> 6 === 3;
  const start = 4 + (version === 3 ? (mono ? 17 : 32) : (mono ? 9 : 17));
  if (!['Xing', 'Info'].includes(frame.toString('latin1', start, start + 4))) return;
  if (frame.length < start + 8) invalid();
  const flags = frame.readUInt32BE(start + 4);
  const tag = start + 8 + (flags & 1 ? 4 : 0) + (flags & 2 ? 4 : 0) + (flags & 4 ? 100 : 0) + (flags & 8 ? 4 : 0);
  if (tag > frame.length) invalid();
  if (tag + 24 > frame.length || !/^(LAME|Lavf|Lavc)/.test(frame.toString('latin1', tag, tag + 4))) return 0;
  const trim = frame.readUIntBE(tag + 21, 3);
  return (trim >> 12) + (trim & 4095);
}

// Count complete MPEG Layer III frames, including variable bit rates. Do not
// trust ID3 duration tags, the first frame's bitrate or client metadata.
function mp3Seconds(bytes: Buffer, maxFrames: number) {
  let pos = 0;
  if (bytes.toString('latin1', 0, 3) === 'ID3') {
    if (bytes.length < 10 || bytes[3] < 2 || bytes[3] > 4) invalid();
    for (let i = 6; i < 10; i++) {
      const byte = bytes[i];
      if (byte >= 128) invalid();
      pos = pos * 128 + byte;
    }
    pos += bytes[3] === 4 && (bytes[5] & 16) ? 20 : 10;
  }
  let end = bytes.length;
  if (end >= 128 && bytes.toString('latin1', end - 128, end - 125) === 'TAG') end -= 128;
  let samples = 0;
  let sampleRate = 0;
  let trim = 0;
  for (let index = 0; pos < end; index++) {
    if (index >= maxFrames || pos + 4 > end || bytes[pos] !== 0xff || (bytes[pos + 1] & 0xe6) !== 0xe2) invalid();
    const version = (bytes[pos + 1] >> 3) & 3;
    const rate = [44100, 48000, 32000][(bytes[pos + 2] >> 2) & 3] / [4, 0, 2, 1][version];
    const bitrate = (version === 3 ? mpeg1 : mpeg2)[bytes[pos + 2] >> 4];
    if (version === 1 || !rate || !bitrate || (index && rate !== sampleRate)) invalid();
    sampleRate = rate;
    const frameSamples = version === 3 ? 1152 : 576;
    const length = Math.floor(frameSamples * bitrate * 125 / rate) + ((bytes[pos + 2] >> 1) & 1);
    if (pos + length > end) invalid();
    const delay = index ? undefined : xingTrim(bytes.subarray(pos, pos + length), version);
    if (delay !== undefined) trim = delay;
    else samples += frameSamples;
    pos += length;
  }
  if (!samples || pos !== end || trim >= samples) invalid();
  return (samples - trim) / sampleRate;
}

function wavSeconds(bytes: Buffer, maxFrames: number) {
  if (bytes.length < 12 || bytes.toString('latin1', 0, 4) !== 'RIFF' ||
      bytes.toString('latin1', 8, 12) !== 'WAVE' || bytes.readUInt32LE(4) !== bytes.length - 8) invalid();
  let format: Buffer | undefined;
  let data: Buffer | undefined;
  for (let pos = 12, chunks = 0; pos < bytes.length; chunks++) {
    if (chunks >= 1024 || pos + 8 > bytes.length) invalid();
    const id = bytes.toString('latin1', pos, pos + 4);
    const length = bytes.readUInt32LE(pos + 4);
    pos += 8;
    if (pos + length > bytes.length) invalid();
    if (id === 'fmt ') {
      if (format || length < 16) invalid();
      format = bytes.subarray(pos, pos + length);
    } else if (id === 'data') {
      if (data || !length) invalid();
      data = bytes.subarray(pos, pos + length);
    }
    pos += length + (length % 2);
  }
  if (!format || !data) invalid();
  let codec = format.readUInt16LE(0);
  if (codec === 0xfffe) {
    if (format.length < 40 || format.readUInt16LE(16) < 22 ||
        format.toString('hex', 26, 40) !== '000000001000800000aa00389b71') invalid();
    codec = format.readUInt16LE(24);
  }
  if (codec === 0x55) return mp3Seconds(data, maxFrames);
  const channels = format.readUInt16LE(2);
  const rate = format.readUInt32LE(4);
  const blockSize = format.readUInt16LE(12);
  const bits = format.readUInt16LE(14);
  if (!channels || !rate || !blockSize || data.length % blockSize || blockSize !== channels * Math.ceil(bits / 8) ||
      format.readUInt32LE(8) !== rate * blockSize) invalid();
  const pcm = codec === 1 && bits > 0 && bits <= 64;
  const floatingPoint = codec === 3 && [32, 64].includes(bits);
  const companded = (codec === 6 || codec === 7) && bits === 8;
  if (!pcm && !floatingPoint && !companded) invalid();
  return data.length / blockSize / rate;
}

export function readMinimaxAudios(sources: VideoSource[]) {
  return readReferenceAudios(sources, 'minimax');
}

export async function readReferenceAudios(sources: VideoSource[], provider: string, model = '', videoSeconds = 0) {
  const h3 = provider === 'minimax';
  const profile = provider === 'meaicc' ? meaiccProfile(model) : undefined;
  const max = h3 ? H3_MAX_AUDIOS : profile?.audios ?? 0;
  if (sources.length > max) throw new VideoInputError('当前设置最多支持 ' + max + ' 段参考音频');
  const audios = [];
  let total = 0;
  let bytesRead = 0;
  for (const source of sources) {
    if (h3 && source.size > H3_MAX_AUDIO_BYTES) throw new VideoInputError('单段参考音频不能超过 15 MiB');
    bytesRead += source.size;
    if (bytesRead > MAX_VIDEO_INPUT_BYTES) throw new VideoInputError('参考音频超出本站上传限制');
    const wav = /^audio\/(?:wav|wave|x-wav|vnd\.wave)$/.test(source.type);
    if (!source.size || (!wav && !/^audio\/(?:mpeg|mp3|x-mp3)$/.test(source.type))) invalid();
    const bytes = 'buffer' in source ? source.buffer : Buffer.from(await source.arrayBuffer());
    if (bytes.length !== source.size) invalid();
    // H3 needs fewer than 700 frames for 15 seconds. For other channels,
    // the shortest possible Layer III frame is 24 bytes.
    const maxFrames = h3 ? 700 : Math.floor(bytes.length / 24);
    const seconds = wav ? wavSeconds(bytes, maxFrames) : mp3Seconds(bytes, maxFrames);
    if (!Number.isFinite(seconds) || seconds <= 0) invalid();
    if (h3 && (seconds < 2 || seconds > H3_MAX_AUDIO_SECONDS)) throw new VideoInputError('每段参考音频须为 2–15 秒');
    total += seconds;
    if (h3 && total > H3_MAX_AUDIO_SECONDS) throw new VideoInputError('参考音频总时长不能超过 15 秒');
    if (profile?.maxMotionSeconds && total + videoSeconds - profile.maxMotionSeconds > 1e-9) {
      throw new VideoInputError('参考视频和音频合计不能超过 ' + profile.maxMotionSeconds + ' 秒');
    }
    audios.push({ mimeType: wav ? 'audio/wav' : 'audio/mpeg', data: bytes.toString('base64') });
  }
  return audios;
}
