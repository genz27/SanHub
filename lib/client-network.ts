const NETWORK_MESSAGE = /^(?:failed to fetch|fetch failed|load failed|network error|networkerror when attempting to fetch resource\.?|network request failed|the network connection was lost\.?)$/i;

export function isNetworkMessage(value: unknown): boolean {
  return typeof value === 'string' && NETWORK_MESSAGE.test(value.trim());
}

export function isNetworkInterruption(error: unknown): boolean {
  return error instanceof Error && (
    isNetworkMessage(error.message) || error.name === 'TimeoutError' || error.name === 'AbortError'
  );
}

class ApiResponseError extends Error {}

function waitForRetry(ms: number, signal?: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    signal?.throwIfAborted();
    function abort() {
      clearTimeout(timer);
      reject(signal?.reason);
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', abort);
      resolve();
    }, ms);
    signal?.addEventListener('abort', abort, { once: true });
  });
}

function retryDelay(header: string | null, attempt: number) {
  const delay = 800 * 2 ** attempt + Math.floor(Math.random() * 250);
  if (!header) return delay;
  const retryAfter = /^\d+$/.test(header) ? Number(header) * 1000 : Date.parse(header) - Date.now();
  return Number.isFinite(retryAfter) ? Math.max(delay, retryAfter) : delay;
}

type ReadOptions = {
  signal?: AbortSignal;
  timeoutMs?: number;
  lookupSubmission?: boolean;
};

// Only GETs are replayable. Keep cancellation active during both the body read and backoff.
export async function readApiJson<T>(url: string, options: ReadOptions = {}): Promise<T> {
  const { signal, timeoutMs = 20000, lookupSubmission = false } = options;
  const retries = lookupSubmission ? 4 : 2;
  for (let attempt = 0; ; attempt++) {
    signal?.throwIfAborted();
    const controller = new AbortController();
    const abort = () => controller.abort();
    signal?.addEventListener('abort', abort, { once: true });
    const timer = setTimeout(abort, timeoutMs);
    let delay: number;
    try {
      const response = await fetch(url, { method: 'GET', cache: 'no-store', signal: controller.signal });
      if (response.ok) return await response.json();
      const transient = [408, 429, 500, 502, 503, 504].includes(response.status)
        || (lookupSubmission && response.status === 404);
      delay = retryDelay(response.headers.get('Retry-After'), attempt);
      if (!transient || attempt >= retries || delay > 30000) {
        const payload = await response.json().catch(() => null);
        throw new ApiResponseError(payload?.error || '请求失败 (HTTP ' + response.status + ')');
      }
      await response.body?.cancel().catch(() => {});
    } catch (error) {
      signal?.throwIfAborted();
      if (error instanceof ApiResponseError || attempt >= retries ||
        (!isNetworkInterruption(error) && !(error instanceof SyntaxError))) throw error;
      delay = retryDelay(null, attempt);
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener('abort', abort);
    }
    await waitForRetry(delay, signal);
  }
}
