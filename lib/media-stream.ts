import { createReadStream, promises as fs } from 'node:fs';
import { Readable } from 'node:stream';
import path from 'node:path';

export function byteRange(header: string | null, length: number) {
  if (!header) return null;
  const match = /^bytes=(\d*)-(\d*)$/.exec(header.trim());
  if (!match || (!match[1] && !match[2])) return false;
  const start = match[1] ? Number(match[1]) : Math.max(0, length - Number(match[2]));
  const end = !match[1] || !match[2] ? length - 1 : Math.min(length - 1, Number(match[2]));
  if (start > end || start >= length) return false;
  return { start, end };
}

export async function streamMediaFile(request: Request, identifier: string, id: string) {
  const filename = identifier.slice(5);
  if (!filename || path.basename(filename) !== filename || /[\\/:]/.test(filename)) return new Response(null, { status: 404 });
  const file = path.join(process.env.DATA_DIR || './data', 'media', filename);
  const stat = await fs.stat(file).catch(() => null);
  if (!stat?.isFile()) return new Response(null, { status: 404 });
  const mimeTypes: Record<string, string> = {
    '.mp4': 'video/mp4', '.webm': 'video/webm', '.mov': 'video/quicktime',
    '.png': 'image/png', '.jpeg': 'image/jpeg', '.jpg': 'image/jpeg', '.webp': 'image/webp', '.gif': 'image/gif',
  };
  const extension = path.extname(file).toLowerCase();
  const etag = '"' + encodeURIComponent(id) + '-' + stat.size + '-' + Math.round(stat.mtimeMs) + '"';
  const query = new URL(request.url).searchParams;
  if (query.get('preview') === '1') {
    const { localPreview } = await import('./media-preview');
    return localPreview(file, etag);
  }
  const headers = new Headers({
    'Content-Type': mimeTypes[extension] || 'application/octet-stream',
    'Accept-Ranges': 'bytes', 'Cache-Control': 'private, no-store',
    ETag: etag, Vary: 'Cookie', 'X-Content-Type-Options': 'nosniff',
  });
  if (query.get('download') === '1') {
    headers.set('Content-Disposition', 'attachment; filename="sanhub-' + encodeURIComponent(id) + extension + '"');
  }
  const validators = request.headers.get('if-none-match')?.split(',').map(item => item.trim());
  if (validators?.includes(etag) || validators?.includes('*')) return new Response(null, { status: 304, headers });
  const condition = request.headers.get('if-range');
  const range = condition && condition !== etag ? null : byteRange(request.headers.get('range'), stat.size);
  if (range === false) {
    headers.set('Content-Range', 'bytes */' + stat.size);
    return new Response(null, { status: 416, headers });
  }
  if (range) headers.set('Content-Range', `bytes ${range.start}-${range.end}/${stat.size}`);
  headers.set('Content-Length', String(range ? range.end - range.start + 1 : stat.size));
  if (request.method === 'HEAD') return new Response(null, { status: range ? 206 : 200, headers });
  const stream = createReadStream(file, { ...range, signal: request.signal });
  return new Response(Readable.toWeb(stream) as ReadableStream, { status: range ? 206 : 200, headers });
}
