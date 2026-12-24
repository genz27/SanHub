export type BucketFrame = {
  scope: string;
  bytes: Buffer;
  type: string;
  etag: string;
  length: number;
};

export class FrameCache {
  private readonly entries = new Map<string, { frame: BucketFrame; expires: number; timer: NodeJS.Timeout }>();
  private used = 0;

  constructor(private readonly budget: number, private readonly ttl: number) {}

  get(id: string, scope: string) {
    const entry = this.entries.get(id);
    if (!entry) return;
    if (entry.expires <= Date.now() || entry.frame.scope !== scope) {
      this.delete(id);
      return;
    }
    this.entries.delete(id);
    this.entries.set(id, entry);
    return entry.frame;
  }

  put(id: string, frame: BucketFrame) {
    this.delete(id);
    if (!frame.bytes.length || frame.bytes.length > this.budget) return;
    while (this.used + frame.bytes.length > this.budget || this.entries.size >= 1024) {
      this.delete(this.entries.keys().next().value!);
    }
    this.used += frame.bytes.length;
    const timer = setTimeout(() => this.delete(id), this.ttl);
    timer.unref();
    this.entries.set(id, { frame, expires: Date.now() + this.ttl, timer });
  }

  delete(id?: string) {
    if (id === undefined) {
      this.entries.forEach(entry => clearTimeout(entry.timer));
      this.entries.clear();
      this.used = 0;
    } else {
      const entry = this.entries.get(id);
      if (!entry) return;
      clearTimeout(entry.timer);
      this.used -= entry.frame.bytes.length;
      this.entries.delete(id);
    }
  }
}

const MiB = 1024 * 1024;
export const posters = new FrameCache(12 * MiB, 15 * 60000);
export const sources = new FrameCache(48 * MiB, 90000);
export const pending = new Map<string, { scope: string; work: Promise<BucketFrame> }>();

export function invalidateBucketMedia(id?: string) {
  posters.delete(id);
  sources.delete(id);
  if (id === undefined) pending.clear();
  else pending.delete(id);
}
