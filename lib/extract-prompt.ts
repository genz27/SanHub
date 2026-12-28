export const maxFrames = 6;
export const maxFrameBytes = 1_500_000;
export const maxExtractionBytes = 5_000_000;
export const extractionRate = 5;
export type ExtractionMedia = {
  kind: 'image' | 'video';
  frames: string[];
  seconds?: number;
};

export function sanitizeExtractedPrompt(text: string): string {
  return text.trim().replace(/^```[\w]*\s*/, '').replace(/\s*```$/, '')
    .replace(/^(提示词[:：]\s*)/, '').trim();
}

export async function requestExtractedPrompt(
  input: ExtractionMedia | { image: string }, signal?: AbortSignal
): Promise<{ prompt: string; cost: number }> {
  const media = 'image' in input ? { kind: 'image', frames: [input.image] } : input;
  const res = await fetch('/api/extract-prompt', {
    method: 'POST', signal, headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ...media, requestId: crypto.randomUUID() }),
  });
  const data = await res.json().catch(() => null);
  if (!res.ok || !data?.success || !data.data?.prompt) {
    throw new Error(data?.error || '反推失败，请检查网络或稍后再试');
  }
  return data.data;
}
