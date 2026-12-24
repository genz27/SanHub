export const MAX_STORED_REFERENCE_IMAGES = 20;
export const MAX_REFERENCE_BYTES = 10 * 1024 * 1024;

export type ReferenceImage = { mimeType: string; data: string };

export function validReference(image: unknown): image is ReferenceImage {
  const { mimeType, data } = (image ?? {}) as Partial<ReferenceImage>;
  if (!mimeType || !/^image\/(png|jpeg|webp)$/.test(mimeType) || !data || typeof data !== 'string') return false;
  if (data.length > Math.ceil(MAX_REFERENCE_BYTES / 3) * 4 + 100) return false;
  const prefix = 'data:' + mimeType + ';base64,';
  const raw = data.startsWith(prefix) ? data.slice(prefix.length) : data;
  return raw.length >= 4 && raw.length % 4 === 0 && Buffer.byteLength(raw, 'base64') <= MAX_REFERENCE_BYTES &&
    /^[A-Za-z0-9+/]+={0,2}$/.test(raw);
}
