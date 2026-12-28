import { randomUUID } from 'node:crypto';
import { open, unlink, type FileHandle } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ImageBucketConfig } from '@/types';
import { extractFrame } from './media-preview';
import { isEdgeBucket } from './r2-edge';

type SaveFrame = (bucket: ImageBucketConfig, data: Buffer, length: number, type: string,
  key: string, signal: AbortSignal) => Promise<string>;

// Bound both the number of private scratch files and the number of waiting uploads.
const maxSource = 512 * 1024 * 1024;
const queue: Array<() => void> = [];
let active = 0;

async function reserve(signal?: AbortSignal) {
  if (signal?.aborted) return false;
  if (active < 4) {
    active++;
    return true;
  }
  if (queue.length >= 12) return false;
  return new Promise<boolean>(resolve => {
    const finish = (ready: boolean) => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', cancel);
      resolve(ready);
    };
    const start = () => finish(true);
    const cancel = () => {
      const index = queue.indexOf(start);
      if (index >= 0) queue.splice(index, 1);
      finish(false);
    };
    const timer = setTimeout(cancel, 15_000);
    signal?.addEventListener('abort', cancel, { once: true });
    queue.push(start);
  });
}

function release() {
  const next = queue.shift();
  if (next) next();
  else active--;
}

// Streams are spooled with backpressure. A real seekable file also handles MP4s
// whose sample tables follow the video data, without fetching the object again.
export async function createR2Preview(
  bucket: ImageBucketConfig, key: string, type: string, length: number,
  buffer?: Buffer, signal?: AbortSignal
) {
  if (!isEdgeBucket(bucket) || length > maxSource ||
      !/^(?:image\/|video\/|application\/octet-stream$)/.test(type) ||
      /-ref-\d+[.-]/i.test(key.split('/').at(-1) || '')) return;
  if (!await reserve(signal)) {
    if (!signal?.aborted) console.warn('[R2Preview] Capacity exceeded');
    return;
  }

  let file: FileHandle | undefined;
  let input: string | Buffer;
  try {
    if (buffer && type.startsWith('image/')) input = buffer;
    else {
      input = join(tmpdir(), 'sanhub-preview-' + randomUUID());
      file = await open(input, 'wx', 0o600);
    }
  } catch {
    release();
    console.warn('[R2Preview] Cannot open scratch file');
    return;
  }

  let failed = false;
  async function write(chunk: Buffer) {
    if (!file || failed) return;
    try {
      await file.writeFile(chunk);
    } catch {
      failed = true;
      console.warn('[R2Preview] Cannot write scratch file');
    }
  }

  return {
    write,
    async publish(save: SaveFrame) {
      try {
        if (buffer && file) await write(buffer);
        if (failed) return;
        await file?.close();
        const jpeg = await extractFrame(input);
        await save(bucket, jpeg, jpeg.length, 'image/jpeg', key + '.preview.jpg', AbortSignal.timeout(8000));
      } catch {
        // A missing derivative must never cause a second upload or refund of a saved original.
        console.warn('[R2Preview] Preview unavailable');
      }
    },
    async dispose() {
      try {
        await file?.close();
        if (typeof input === 'string') await unlink(input);
      } catch {
        console.warn('[R2Preview] Scratch cleanup failed');
      } finally {
        release();
      }
    },
  };
}
