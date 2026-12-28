import { deliver } from './deliver.mjs';

const encoder = new TextEncoder();
const privateError = status => new Response(null, { status, headers: { 'Cache-Control': 'private, no-store' } });
const bytes = hex => Uint8Array.from(hex.match(/../g), pair => Number.parseInt(pair, 16));
const hex = data => Array.from(new Uint8Array(data), b => b.toString(16).padStart(2, '0')).join('');

async function authorize(request, env, url, service) {
  const key = await crypto.subtle.importKey('raw', encoder.encode(env.R2_EDGE_SECRET),
    { name: 'HMAC', hash: 'SHA-256' }, false, ['sign', 'verify']);
  const nonce = Date.now() + '.' + crypto.randomUUID();
  const mac = await crypto.subtle.sign('HMAC', key, encoder.encode(`request\n${nonce}\n${url.pathname}`));
  const headers = new Headers({ 'X-SanHub-Edge': nonce + '.' + hex(mac), 'Cache-Control': 'no-store' });
  // Never forward client-supplied routing, internal or cache override headers.
  for (const name of [service ? 'authorization' : 'cookie', 'range', 'if-range', 'if-none-match', 'if-modified-since']) {
    const value = request.headers.get(name);
    if (value) headers.set(name, value);
  }
  // A same-zone fetch from a Worker Route goes to the existing origin.
  const response = await fetch(url.href, { method: request.method, headers, redirect: 'manual', cache: 'no-store' });
  const descriptor = response.headers.get('x-sanhub-asset');
  if (descriptor === null) return response; // Auth errors, pending tasks or non-R2 storage.
  const match = /^([a-zA-Z0-9_-]{1,4096})\.([0-9a-f]{64})$/.exec(descriptor);
  if (response.status !== 204 || !match ||
      !await crypto.subtle.verify('HMAC', key, bytes(match[2]), encoder.encode(`asset\n${nonce}\n${match[1]}`))) {
    await response.body?.cancel();
    return privateError(502);
  }
  const encoded = match[1].replace(/-/g, '+').replace(/_/g, '/');
  return JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(encoded), c => c.charCodeAt(0))));
}

function matches(asset, url, id, service) {
  const query = url.searchParams;
  const input = service ? null : query.get('input');
  const download = query.get('download') === '1';
  const preview = !service && !download && input === null && query.get('preview') === '1';
  const expected = input === null ? id : id + '-ref-' + Number(input);
  const filename = asset.key.split('/').at(-1);
  return asset.service === service && asset.id === expected && asset.download === download &&
    asset.preview === preview && typeof asset.video === 'boolean' && (!input || !asset.video) &&
    (filename.startsWith(expected + '.') || filename.startsWith(expected + '-')) &&
    !asset.key.split('/').some(part => !part || part === '.' || part === '..' || part.includes('\\'));
}

const worker = {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    if (url.hostname !== env.MEDIA_HOST || url.protocol !== 'https:') return privateError(404);
    const web = /^\/api\/media\/([a-zA-Z0-9_-]{1,128})\/?$/.exec(url.pathname);
    const api = /^\/api\/v1\/(?:videos|images)\/([a-zA-Z0-9_-]{1,128})\/content\/?$/.exec(url.pathname);
    if (!web && !api) {
      // V1 creation and status routes share a prefix with the content endpoints.
      if (/^\/api\/v1\/(?:videos|images)\//.test(url.pathname)) return fetch(request);
      return privateError(404);
    }
    if (request.method !== 'GET' && request.method !== 'HEAD') return privateError(405);
    if (!env.MEDIA || !env.R2_EDGE_BUCKET || !(env.R2_EDGE_SECRET?.length >= 32)) return privateError(503);
    try {
      const asset = await authorize(request, env, url, !!api);
      if (asset instanceof Response) return asset;
      if (asset.bucket !== env.R2_EDGE_BUCKET || !matches(asset, url, (web || api)[1], !!api)) return privateError(502);
      return await deliver(request, env, ctx, asset);
    } catch {
      return privateError(502);
    }
  },
};

export default worker;
