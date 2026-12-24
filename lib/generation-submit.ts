import { isNetworkInterruption, readApiJson } from './client-network';
import type { MediaKind } from './media-providers';
import { GENERATION_SUBMIT_TIMEOUT_MS } from './polling-timeouts';

export async function fetchGenerationSubmit(
  input: RequestInfo | URL,
  init: RequestInit = {}
): Promise<Response> {
  if (!init.signal && typeof AbortSignal.timeout === 'function') {
    // Keep the deadline active if a connection stalls after the response headers.
    return fetch(input, { ...init, signal: AbortSignal.timeout(GENERATION_SUBMIT_TIMEOUT_MS) });
  }
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), GENERATION_SUBMIT_TIMEOUT_MS);
  const upstreamSignal = init.signal;

  const abortHandler = () => {
    controller.abort();
  };

  try {
    if (upstreamSignal) {
      if (upstreamSignal.aborted) {
        controller.abort();
      } else {
        upstreamSignal.addEventListener('abort', abortHandler, { once: true });
      }
    }

    return await fetch(input, {
      ...init,
      signal: controller.signal,
    });
  } finally {
    clearTimeout(timeoutId);
    upstreamSignal?.removeEventListener('abort', abortHandler);
  }
}

type Submission = { id: string; type: string; status: string; errorMessage?: string };

export type SubmissionIntent = {
  id: string;
  signature: string;
  files: WeakRef<File>[];
};

// Retain a key only while the exact draft is unconfirmed. File identity includes upload order.
export function submissionIntent(previous: SubmissionIntent | undefined, signature: string, files: File[]): SubmissionIntent {
  if (previous && previous.signature === signature && previous.files.length === files.length
    && files.every((file, i) => previous.files[i].deref() === file)) return previous;
  const id = crypto.randomUUID?.() ?? Array.from(crypto.getRandomValues(new Uint32Array(4))).join('-');
  return { id, signature, files: files.map(file => new WeakRef(file)) };
}

// Match admitGeneration's existing primary key so recovery uses the authenticated status endpoint.
export async function submissionStatusId(userId: string, kind: MediaKind, requestId: string) {
  const seed = new TextEncoder().encode(JSON.stringify([userId, kind, requestId]));
  const digest = await crypto.subtle.digest('SHA-256', seed);
  const hash = Array.from(new Uint8Array(digest, 0, 16), b => b.toString(16).padStart(2, '0')).join('');
  return [hash.slice(0, 8), hash.slice(8, 12), hash.slice(12, 16), hash.slice(16, 20), hash.slice(20)].join('-');
}

export async function submitStudioGeneration(
  kind: MediaKind, body: string | FormData, requestId: string, userId: string | undefined,
  onChecking: () => void
): Promise<Submission | null> {
  const url = '/api/generate/' + (kind === 'video' ? 'sora' : 'image');
  let response: Response | undefined;
  let result: { error?: string; data?: Submission } | undefined;
  try {
    response = await fetchGenerationSubmit(url, {
      method: 'POST', headers: typeof body === 'string' ? { 'Content-Type': 'application/json' } : undefined, body,
    });
    if (response.status === 413) throw new Error('上传请求过大，请减小素材体积');
    result = await response.json();
  } catch (error) {
    if (!isNetworkInterruption(error) && !(error instanceof SyntaxError)) throw error;
  }
  if (response?.ok && result?.data?.id) return result.data;
  if (result?.error || (response && !response.ok && response.status < 500 && response.status !== 408)) {
    throw new Error(result?.error || '提交失败 (HTTP ' + response?.status + ')');
  }

  // A lost response can follow a successful debit. Never retry the POST automatically.
  onChecking();
  if (!userId || !crypto.subtle) return null;
  try {
    const id = await submissionStatusId(userId, kind, requestId);
    const data = await readApiJson<{ data: Submission }>('/api/generate/status/' + id, {
      timeoutMs: 6000, lookupSubmission: true,
    });
    return data.data?.id === id ? data.data : null;
  } catch {
    return null;
  }
}
