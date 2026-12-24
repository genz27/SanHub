import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const run = promisify(execFile);
const inFlight = new Map<string, Promise<Buffer>>();
const queue: Array<() => void> = [];
const parallelism = 2;
let running = 0;

export async function extractFrame(input: string | Buffer, seek = false): Promise<Buffer> {
  if (running >= parallelism) await new Promise<void>(resolve => queue.push(resolve));
  else running++;
  try {
    const file = typeof input === 'string';
    const decoder = run(process.env.FFMPEG_PATH || 'ffmpeg', [
      '-hide_banner', '-loglevel', 'error', '-nostdin', '-max_alloc', '134217728',
      '-threads', '1', '-filter_threads', '1', '-protocol_whitelist', file ? 'file' : seek ? 'cache,pipe' : 'pipe',
      '-format_whitelist', 'mov,matroska,webm,png_pipe,jpeg_pipe,webp_pipe,gif',
      ...(seek ? ['-read_ahead_limit', '25165824'] : []),
      '-i', file ? input : seek ? 'cache:pipe:0' : 'pipe:0', '-map', '0:v:0', '-an', '-sn', '-frames:v', '1',
      '-vf', 'scale=w=min(640\\,iw):h=min(360\\,ih):force_original_aspect_ratio=decrease',
      '-threads', '1', '-c:v', 'mjpeg', '-q:v', '5', '-f', 'image2pipe', 'pipe:1',
    ], { encoding: 'buffer', timeout: 8000, killSignal: 'SIGKILL', maxBuffer: 1024 * 1024, windowsHide: true });
    if (!file && decoder.child.stdin) {
      // ffmpeg can close stdin as soon as the first frame is decoded.
      decoder.child.stdin.on('error', () => {});
      decoder.child.stdin.end(input);
    }
    const { stdout } = await decoder;
    if (!stdout.length) throw new Error('Missing preview frame');
    return stdout;
  } finally {
    const next = queue.shift();
    if (next) next();
    else running--;
  }
}

// Share overlapping work only. Never create local preview copies or retain decoded frames.
export async function localPreview(file: string | Buffer, etag: string) {
  const key = (typeof file === 'string' ? file : 'embedded') + ':' + etag;
  const active = inFlight.get(key);
  const headers = new Headers({
    'Cache-Control': 'private, no-store', 'Content-Type': 'image/jpeg',
    'X-Content-Type-Options': 'nosniff', Vary: 'Cookie', 'X-SanHub-Preview': active ? 'COALESCED' : 'MISS',
  });
  if (!active && inFlight.size >= 48) {
    headers.set('Retry-After', '2');
    return new Response(null, {status: 503, headers});
  }
  try {
    const work = active || extractFrame(file).finally(() => inFlight.delete(key));
    if (!active) inFlight.set(key, work);
    const frame = await work;
    headers.set('Content-Length', String(frame.length));
    return new Response(new Uint8Array(frame), { headers });
  } catch {
    return new Response(null, { status: 502, headers });
  }
}
