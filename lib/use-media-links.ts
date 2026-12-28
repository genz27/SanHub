'use client';

import { useEffect, useMemo, useState } from 'react';
import { useSession } from 'next-auth/react';
import type { GenerationParams } from '@/types';

type MediaLink = { id: string; resultUrl: string; params?: GenerationParams };
type RecordLink = MediaLink & { userId?: string };
type Target = { base: number | null; resource: string };
type Refresh = Target & {
  value?: MediaLink | null;
  next: number;
  failures: number;
};

const EARLY_MS = 60_000;
const BATCH = 100;
const validId = /^[a-zA-Z0-9_-]{1,128}$/;
const expiry = (item?: MediaLink | null) => item?.params?.mediaExpiresAt ?? 0;
const signedPath = (url?: string) => url && /[?&]X-Amz-Signature=/i.test(url) ? url.split('?')[0] : '';

// A feed reload can change every signature, even when only one generation finished.
function reuseDisplayed<T extends RecordLink>(item: T, previous?: RecordLink): T {
  const expires = expiry(previous);
  if (!previous || previous.userId !== item.userId || expires <= Date.now() + EARLY_MS || expires >= expiry(item)) return item;
  const original = signedPath(item.resultUrl);
  const preview = signedPath(item.params?.previewUrl);
  if (!original || !preview || original !== signedPath(previous.resultUrl) ||
      preview !== signedPath(previous.params?.previewUrl)) return item;
  return { ...item, resultUrl: previous.resultUrl, params: {
    ...item.params, previewUrl: previous.params?.previewUrl, mediaExpiresAt: expires,
  } };
}

// Missing link fields must also replace old signatures. Never merge server metadata into a record.
function linksOnly({ id, resultUrl, params }: MediaLink): MediaLink {
  return { id, resultUrl, params: {
    previewUrl: params?.previewUrl, downloadUrl: params?.downloadUrl, mediaExpiresAt: params?.mediaExpiresAt,
    sourceImageUrl: params?.sourceImageUrl, sourceVideoUrl: params?.sourceVideoUrl, referenceImages: params?.referenceImages,
    sourceVideoDownloadUrl: params?.sourceVideoDownloadUrl,
  } };
}

function current(entry: Refresh | undefined, target?: Target) {
  if (!entry || !target || entry.resource !== target.resource) return;
  return entry.base === target.base || (target.base && expiry(entry.value) > target.base) ? entry : undefined;
}

function watchLinks(plan: string, cache: Map<string, Refresh>, publish: () => void) {
  const targets = new Map<string, Target>(JSON.parse(plan));
  const before = cache.size;
  for (const id of Array.from(cache.keys())) if (!targets.has(id)) cache.delete(id);
  if (cache.size !== before) publish();
  if (!targets.size) return;
  for (const [id, target] of Array.from(targets)) {
    if (!current(cache.get(id), target)) {
      cache.set(id, { ...target, next: target.base ? target.base - EARLY_MS : 0, failures: 0 });
    }
  }

  let stopped = false;
  let active: AbortController | undefined;
  let timer: ReturnType<typeof setTimeout>;
  function schedule() {
    clearTimeout(timer);
    if (active || stopped || document.hidden || navigator.onLine === false) return;
    let next = Infinity;
    cache.forEach(entry => { next = Math.min(next, entry.next); });
    if (Number.isFinite(next)) timer = setTimeout(refresh, Math.min(2_147_483_647, Math.max(0, next - Date.now())));
  }

  function retry(entry: Refresh, until = 0) {
    const delay = Math.min(300_000, 5000 * 2 ** entry.failures++);
    entry.next = Math.max(Date.now() + delay, until);
    if ((expiry(entry.value) || entry.base || 0) <= Date.now()) entry.value = null;
  }

  async function refresh() {
    if (stopped || active || document.hidden || navigator.onLine === false) return;
    const now = Date.now();
    const due = Array.from(cache.keys()).filter(id => cache.get(id)!.next <= now);
    if (!due.length) return schedule();
    const ids = due.slice(0, BATCH);
    const controller = new AbortController();
    active = controller;
    const timeout = setTimeout(() => controller.abort(), 15_000);
    let until = 0;
    try {
      const response = await fetch('/api/user/media-links', {
        method: 'POST', cache: 'no-store', signal: controller.signal,
        headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ids }),
      });
      if (stopped) return;
      if (!response.ok) {
        if (response.status === 401 || response.status === 403) {
          cache.forEach(entry => { entry.value = null; entry.next = Infinity; });
          return;
        }
        if (response.status >= 400 && response.status < 500 && ![408, 429].includes(response.status)) {
          for (const id of ids) { cache.get(id)!.value = null; cache.get(id)!.next = Infinity; }
          return;
        }
        const wait = response.headers.get('Retry-After');
        if (wait) until = /^\d+$/.test(wait) ? Date.now() + Number(wait) * 1000 : Date.parse(wait) || 0;
        throw new Error('Media link refresh failed');
      }
      const body: { success: boolean; data: MediaLink[] } = await response.json();
      if (stopped) return;
      if (!body?.success || !Array.isArray(body.data)) throw new Error('Invalid media link response');
      const result = new Map(body.data.map(item => [item.id, item]));
      for (const id of ids) {
        const entry = cache.get(id)!;
        const link = result.get(id);
        const expires = expiry(link);
        if (link && (typeof link.resultUrl !== 'string' || (expires && (!Number.isFinite(expires)
          || expires <= Math.max(Date.now(), entry.base || 0, expiry(entry.value)))))) {
          retry(entry);
          continue;
        }
        // A successful response omits records that were removed or are no longer authorized.
        entry.value = link ? linksOnly(link) : null;
        entry.next = expires ? Math.max(Date.now() + 5000, expires - EARLY_MS) : Infinity;
        entry.failures = 0;
      }
    } catch {
      if (!stopped) for (const id of due) retry(cache.get(id)!, until);
    } finally {
      clearTimeout(timeout);
      active = undefined;
      if (!stopped) { publish(); schedule(); }
    }
  }

  document.addEventListener('visibilitychange', schedule);
  window.addEventListener('pageshow', schedule);
  window.addEventListener('focus', schedule);
  window.addEventListener('online', schedule);
  schedule();
  return () => {
    stopped = true;
    active?.abort();
    clearTimeout(timer);
    document.removeEventListener('visibilitychange', schedule);
    window.removeEventListener('pageshow', schedule);
    window.removeEventListener('focus', schedule);
    window.removeEventListener('online', schedule);
  };
}

export function useMediaLinks<T extends RecordLink>(items: T[], extraIds: (string | null)[] = []) {
  const { data: session } = useSession();
  const viewer = session?.user.id;
  const admin = session?.user.role === 'admin';
  const store = useMemo(() => ({
    viewer, admin, entries: new Map<string, Refresh>(), displayed: new Map<string, RecordLink>(),
  }), [viewer, admin]);
  const [snapshot, setSnapshot] = useState<{ owner: typeof store; entries: Map<string, Refresh> }>();
  const cache = snapshot?.owner === store ? snapshot.entries : undefined;
  const extra = JSON.stringify(Array.from(new Set(extraIds.filter(Boolean))));
  const records = useMemo(() => !viewer ? [] : items
    .filter(item => admin || !item.userId || item.userId === viewer)
    .map(item => reuseDisplayed(item, store.displayed.get(item.id))), [items, viewer, admin, store]);
  const targets = useMemo(() => {
    const wanted = new Map<string, Target>();
    if (viewer) for (const id of JSON.parse(extra) as string[]) if (validId.test(id)) wanted.set(id, { base: null, resource: '' });
    for (const item of records) {
      const expires = expiry(item);
      if (expires && validId.test(item.id)) wanted.set(item.id, { base: expires, resource: signedPath(item.resultUrl) });
      else wanted.delete(item.id);
    }
    return wanted;
  }, [records, extra, viewer]);
  // A recreated list or array of source IDs must not restart an in-flight batch.
  const plan = useMemo(() => JSON.stringify(Array.from(targets)), [targets]);
  useEffect(() => watchLinks(plan, store.entries, () => {
    const entries = new Map<string, Refresh>();
    store.entries.forEach((entry, id) => entries.set(id, { ...entry }));
    setSnapshot({ owner: store, entries });
  }), [plan, store]);

  const result = useMemo(() => {
    const byId = new Map<string, MediaLink>();
    const merged: T[] = [];
    for (const item of records) {
      const override = current(cache?.get(item.id), targets.get(item.id))?.value;
      if (override === null) {
        byId.set(item.id, { id: item.id, resultUrl: '' });
        continue;
      }
      let record = item;
      if (override) {
        const params = { ...item.params, ...override.params };
        // A local result may still require renewal of a signed reference.
        if (!params.previewUrl && override.resultUrl === item.resultUrl && item.resultUrl.startsWith('/api/media/') &&
            item.params?.previewUrl === item.resultUrl + '?preview=1') params.previewUrl = item.params.previewUrl;
        record = { ...item, resultUrl: override.resultUrl, params };
      }
      merged.push(record);
      byId.set(record.id, record);
    }
    for (const [id, target] of Array.from(targets)) {
      if (target.base !== null) continue;
      const value = current(cache?.get(id), target)?.value;
      if (value !== undefined) byId.set(id, value ?? { id, resultUrl: '' });
    }
    return { items: merged, get: (id: string | null): MediaLink | undefined => !id ? undefined
      : validId.test(id) ? byId.get(id) : { id, resultUrl: '' } };
  }, [records, targets, cache]);
  useEffect(() => {
    store.displayed = new Map(result.items.filter(item => expiry(item)).map(item => [item.id, item]));
  }, [store, result]);
  return result;
}
