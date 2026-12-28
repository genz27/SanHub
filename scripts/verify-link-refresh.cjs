// node --test scripts/verify-link-refresh.cjs. The clock, DOM and HTTP transport are local doubles.
require('./load-typescript.cjs');
const assert = require('node:assert/strict');
const { test } = require('node:test');
const React = require('react');
const auth = require('next-auth/react');
const { useMediaLinks: renderLinks } = require('../lib/use-media-links.ts');
const { downloadAsset } = require('../lib/download.ts');

const signed = (id, ttl = 900_000) => ({
  id, userId: 'owner', resultUrl: 'https://media.invalid/' + id,
  params: { mediaExpiresAt: Date.now() + ttl, previewUrl: 'old-preview', downloadUrl: 'old-download', model: 'kept' },
});
const ok = data => Response.json({ success: true, data });

function fixture(t) {
  for (const [name, value] of Object.entries({
    window: Object.assign(new EventTarget(), { location: { origin: 'https://studio.invalid' } }),
    document: new EventTarget(), navigator: { onLine: true },
  })) {
    const previous = Object.getOwnPropertyDescriptor(globalThis, name);
    Object.defineProperty(globalThis, name, { value, configurable: true });
    t.after(() => previous ? Object.defineProperty(globalThis, name, previous) : Reflect.deleteProperty(globalThis, name));
  }
  const state = { user: { id: 'owner' }, calls: [], respond: () => ok([]) };
  t.mock.method(auth, 'useSession', () => ({ data: { user: state.user } }));
  t.mock.method(globalThis, 'fetch', async (path, init) => {
    const ids = JSON.parse(init.body).ids;
    state.calls.push({ path, ...init, ids });
    return state.respond(ids);
  });
  let now = 1_800_000_000_000;
  const timers = new Map();
  t.mock.method(Date, 'now', () => now);
  t.mock.method(globalThis, 'setTimeout', (fn, delay) => {
    const key = Symbol();
    timers.set(key, { fn, due: now + delay });
    return key;
  });
  t.mock.method(globalThis, 'clearTimeout', key => timers.delete(key));
  state.advance = async (ms = 0) => {
    now += ms;
    for (let i = 0; i < 20; i++) {
      const ready = Array.from(timers).find(([, timer]) => timer.due <= now);
      if (!ready) return;
      timers.delete(ready[0]);
      void ready[1].fn();
      await new Promise(resolve => setImmediate(resolve));
    }
    assert.fail('Unexpected refresh loop');
  };

  // Preserve dependencies and unmount cleanups across explicit hook renders.
  const slots = [];
  let cursor;
  function memo(fn, deps) {
    const i = cursor++;
    if (!slots[i] || deps.some((dep, k) => !Object.is(slots[i].deps[k], dep))) slots[i] = { deps, value: fn() };
    return slots[i].value;
  }
  t.mock.method(React, 'useMemo', memo);
  t.mock.method(React, 'useState', initial => {
    const i = cursor++;
    slots[i] ??= { value: initial };
    return [slots[i].value, value => { slots[i].value = value; }];
  });
  t.mock.method(React, 'useEffect', (fn, deps) => {
    const i = cursor;
    memo(() => {
      slots[i]?.value?.();
      return fn();
    }, deps);
  });
  state.render = (items, extras = []) => { cursor = 0; return renderLinks(items, extras); };
  state.dispose = () => slots.forEach(slot => { if (typeof slot.value === 'function') slot.value(); });
  return state;
}

test('visible links renew once, replace removed signatures and retain business fields', async t => {
  const f = fixture(t);
  const original = signed('item');
  const local = { id: 'local', resultUrl: '/api/media/local' };
  f.respond = () => ok([{ id: 'item', resultUrl: 'fresh',
    params: { mediaExpiresAt: Date.now() + 900_000, model: 'ignored', sourceVideoUrl: 'video' } }]);
  const render = () => f.render([original, local], ['item', 'local']);
  render();
  await f.advance(839_999);
  assert.equal(f.calls.length, 0);
  await f.advance(1);
  assert.equal(f.calls.length, 1);
  assert.equal(f.calls[0].path, '/api/user/media-links');
  assert.equal(f.calls[0].method, 'POST');
  assert.equal(f.calls[0].cache, 'no-store');
  assert.deepEqual(f.calls[0].ids, ['item']);
  const { items, get } = render();
  assert.equal(get('item'), items[0]);
  assert.equal(items[0].resultUrl, 'fresh');
  assert.equal(items[0].params.model, 'kept');
  assert.equal(items[0].params.sourceVideoUrl, 'video');
  assert.equal(items[0].params.downloadUrl, undefined);
  assert.equal(items[0].params.previewUrl, undefined);
  assert.equal(items[1], local);
  assert.equal(original.params.downloadUrl, 'old-download');
  f.dispose();
  await f.advance(900_000);
  assert.equal(f.calls.length, 1);
});

test('missing sources deduplicate, suspend when hidden or offline, resume in batches of 100', async t => {
  const f = fixture(t);
  const ids = Array.from({ length: 103 }, (_, i) => 'source-' + i);
  const render = () => f.render([], [...ids, 'source-0', '../invalid', null]);
  f.respond = batch => ok(batch.slice(1).map(id => signed(id)));
  document.hidden = true;
  assert.equal(render().get(ids[0]), undefined);
  assert.equal(render().get('../invalid').resultUrl, '');
  await f.advance();
  navigator.onLine = false;
  document.hidden = false;
  document.dispatchEvent(new Event('visibilitychange'));
  await f.advance();
  assert.equal(f.calls.length, 0);
  navigator.onLine = true;
  window.dispatchEvent(new Event('online'));
  await f.advance();
  assert.deepEqual(f.calls.map(c => c.ids.length), [100, 3]);
  assert.deepEqual(f.calls.flatMap(c => c.ids), ids);
  assert.equal(render().get(ids[0]).resultUrl, '');
  assert.equal(render().get(ids[1]).resultUrl, signed(ids[1]).resultUrl);
  window.dispatchEvent(new Event('focus'));
  await f.advance();
  assert.equal(f.calls.length, 2);
  f.dispose();
});

test('feed reload keeps live R2 objects until their own renewal, never across paths or viewers', async t => {
  const f = fixture(t);
  const feed = (token, path = 'item') => {
    const original = 'https://media.invalid/' + path;
    const query = '?X-Amz-Signature=' + token;
    return { ...signed('item'), resultUrl: original + query, params: {
      mediaExpiresAt: Date.now() + 900_000, previewUrl: original + '.preview.jpg' + query,
      downloadUrl: original + query + '&download=1', model: token,
    } };
  };
  const first = feed('first');
  f.render([first]);
  await f.advance(120_000);
  const later = feed('later');
  const reused = f.render([later, signed('another')]).items[0];
  assert.equal(reused.resultUrl, first.resultUrl);
  assert.equal(reused.params.previewUrl, first.params.previewUrl);
  assert.equal(reused.params.mediaExpiresAt, first.params.mediaExpiresAt);
  assert.equal(reused.params.downloadUrl, later.params.downloadUrl);
  assert.equal(reused.params.model, 'later');
  f.respond = () => ok([feed('fresh')]);
  await f.advance(719_999);
  assert.equal(f.calls.length, 0);
  await f.advance(1);
  assert.deepEqual(f.calls[0].ids, ['item']);
  assert.equal(f.render([later]).items[0].params.previewUrl, feed('fresh').params.previewUrl);
  const moved = feed('moved', 'another-bucket/item');
  assert.equal(f.render([moved]).items[0].params.previewUrl, moved.params.previewUrl);
  await f.advance(120_000);
  f.user = { id: 'admin', role: 'admin' };
  const admin = feed('admin', 'another-bucket/item');
  assert.equal(f.render([admin]).items[0].params.previewUrl, admin.params.previewUrl);
  f.dispose();
});

test('omitted IDs are revoked, but pending records with references remain visible', async t => {
  const f = fixture(t);
  const rows = [signed('gone', 100), signed('pending', 100)];
  f.respond = () => ok([{ id: 'pending', resultUrl: '', params: {
    referenceImages: ['ref'], mediaExpiresAt: Date.now() + 900_000,
  } }]);
  f.render(rows);
  await f.advance();
  const { items, get } = f.render(rows);
  assert.deepEqual(items.map(item => item.id), ['pending']);
  assert.deepEqual(items[0].params.referenceImages, ['ref']);
  assert.equal(get('gone').resultUrl, '');
  await f.advance(840_000);
  assert.deepEqual(f.calls[1].ids, ['pending']);
  f.dispose();
});

test('renewing bucket references preserves a local video thumbnail', async t => {
  const f = fixture(t);
  const resultUrl = '/api/media/local';
  const rows = [{ id: 'local', resultUrl, params: {
    mediaExpiresAt: Date.now() + 100, previewUrl: resultUrl + '?preview=1', sourceImageUrl: 'old',
  } }];
  f.respond = () => ok([{ id: 'local', resultUrl, params: {
    mediaExpiresAt: Date.now() + 900_000, sourceImageUrl: 'new',
  } }]);
  f.render(rows);
  await f.advance();
  const next = f.render(rows).items[0];
  assert.equal(next.params.sourceImageUrl, 'new');
  assert.equal(next.params.previewUrl, rows[0].params.previewUrl);
  f.dispose();
});

test('identical rerenders do not cancel requests, account change aborts stale work', async t => {
  const f = fixture(t);
  const row = signed('item', 100);
  let release;
  f.respond = () => new Promise(resolve => { release = resolve; });
  f.render([row]);
  await f.advance();
  f.render([row]);
  assert.equal(f.calls[0].signal.aborted, false);
  f.user = { id: 'other' };
  assert.deepEqual(f.render([row]).items, []);
  assert.equal(f.calls[0].signal.aborted, true);
  release(ok([signed('item')]));
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(f.render([row]).get('item'), undefined);
  f.user.role = 'admin';
  f.respond = () => new Response(null, { status: 403 });
  assert.equal(f.render([row]).items.length, 1);
  await f.advance();
  assert.deepEqual(f.render([row]).items, []);
  await f.advance(900_000);
  assert.equal(f.calls.length, 2);
  f.dispose();
});

test('429, 503 and stale links back off without replacing a newer signature', async t => {
  const f = fixture(t);
  const rows = [signed('item', 60_000)];
  f.respond = () => new Response(null, { status: 429, headers: { 'Retry-After': '11' } });
  f.render(rows);
  await f.advance();
  await f.advance(10_999);
  assert.equal(f.calls.length, 1);
  f.respond = () => new Response(null, { status: 503 });
  await f.advance(1);
  await f.advance(9_999);
  assert.equal(f.calls.length, 2);
  f.respond = () => ok([{ ...signed('item', 5_000), resultUrl: 'stale' }]);
  await f.advance(1);
  assert.equal(f.render(rows).items[0].resultUrl, rows[0].resultUrl);
  await f.advance(19_999);
  assert.equal(f.calls.length, 3);
  f.respond = () => ok([{ ...signed('item'), resultUrl: 'renewed' }]);
  await f.advance(1);
  assert.equal(f.render(rows).items[0].resultUrl, 'renewed');
  f.dispose();
});

test('download keeps the signed query intact and uses authenticated local fallback', async t => {
  const f = fixture(t);
  const clicked = [];
  document.body = { appendChild() {} };
  document.createElement = () => ({ click() { clicked.push(this); }, remove() {} });
  const attachment = 'https://media.invalid/obj?x=a%20b%2Bc%2F&y=2';
  await downloadAsset('inline', 'test.mp4', attachment);
  await downloadAsset('/api/media/item?input=1', 'test.png');
  await assert.rejects(downloadAsset('inline', 'test.png', 'javascript:void(0)'));
  assert.deepEqual(clicked.map(a => a.href), [attachment, 'https://studio.invalid/api/media/item?input=1&download=1']);
  assert.equal(clicked[0].referrerPolicy, 'no-referrer');
  assert.equal(clicked[0].download, 'test.mp4');
  assert.equal(f.calls.length, 0);
});
