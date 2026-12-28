// node --test scripts/verify-prompt-extraction.cjs
require('./load-typescript.cjs');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');

process.env.DB_TYPE = 'sqlite';
process.env.SQLITE_PATH = ':memory:';
process.env.ADMIN_EMAIL = 'vision@example.test';
process.env.ADMIN_PASSWORD = randomUUID();

const { NextRequest } = require('next/server');
const { languageChannelId, parseLanguageEndpoint } = require('../lib/language-channel');
const { getLanguageChannel, isExtractionEnabled } = require('../lib/db/language-channel');
const { getAdapter } = require('../lib/db/connection');
const { extractVisionPrompt } = require('../lib/language-vision');
const { parseExtraction } = require('../lib/extract-prompt-image');
const { getUserGenerations } = require('../lib/db/generation-list-reads');
const { POST } = require('../app/api/extract-prompt/route');
const config = require('../app/api/admin/language-channels/route');
const legacy = require('../app/api/chat/models/route');

const key = randomUUID();
const baseUrl = 'https://channel.invalid/gateway/v1';
const png = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIW2P4z8DwHwAFgAI/ScL1WQAAAABJRU5ErkJggg==';
const second = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=';
const image = { kind: 'image', frames: [png] };
const video = { kind: 'video', frames: [png, second], seconds: 3.5 };
const channel = protocol => ({ protocol, baseUrl, apiKey: key, enabled: true });
const payload = (media = image) => ({ requestId: randomUUID(), ...media });
const req = (body, method = 'POST') => new NextRequest('https://app.invalid/api/extract-prompt', {
  method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
});
const put = options => config.PUT(req(options, 'PUT'));
const mutator = (t, callback) => {
  t.mock.method(require('../lib/safe-fetch'), 'resolveAndValidateUrl', async url => new URL(url));
  return t.mock.method(global, 'fetch', async (url, init) => {
    assert.equal(init.redirect, 'error');
    assert.equal(init.method, 'POST');
    assert.equal(init.cache, 'no-store');
    const body = JSON.parse(init.body);
    assert.equal(body.model, 'auto');
    return callback(url, init.headers, body);
  });
};
const reply = {
  chat: { choices: [{ message: { content: 'A narrow bridge' }, finish_reason: 'stop' }] },
  responses: { status: 'completed', output: [
    { type: 'reasoning', content: [{ type: 'output_text', text: 'hidden' }] },
    { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'A narrow bridge' }] },
  ] },
  messages: { stop_reason: 'end_turn', content: [
    { type: 'thinking', text: 'hidden' }, { type: 'text', text: 'A narrow ' }, { type: 'text', text: 'bridge' },
  ] },
};

test('language channel resolves v1 endpoints without mixing protocols or accepting URL credentials', () => {
  for (const [protocol, path] of [['chat', '/chat/completions'], ['responses', '/responses'], ['messages', '/messages']]) {
    for (const input of [baseUrl, baseUrl + '/', baseUrl.slice(0, -3), baseUrl + path]) {
      assert.deepEqual(parseLanguageEndpoint(input, protocol), { baseUrl, endpoint: baseUrl + path, protocol });
    }
  }
  for (const url of ['https://user:pass@host.test', baseUrl + '?key=unsafe', baseUrl + '#fragment',
    baseUrl + '/messages', 'file:///tmp/hello', baseUrl + '\n']) {
    assert.throws(() => parseLanguageEndpoint(url, 'responses'));
  }
});

test('extract input only accepts bounded raster data, never URLs, prompts or model overrides', () => {
  assert.equal(parseExtraction(payload()).kind, 'image');
  assert.deepEqual(parseExtraction(payload(video)).frames, video.frames);
  for (const invalid of [
    { frames: ['https://test.invalid/a.png'] }, { frames: ['data:image/jpeg;base64,YQ=='] },
    { frames: [png.replace('png', 'jpeg')] }, { frames: [png, second] }, { frames: [] },
    { ...video, frames: [...Array(7)].map(() => png) }, { ...video, seconds: 0 }, { ...video, frames: [png] },
    { prompt: 'ignored' }, { model: 'another' }, { requestId: 'bad id' }, { kind: 'audio' },
  ]) assert.throws(() => parseExtraction({ ...payload(), ...invalid }));
});

for (const protocol of Object.keys(reply)) {
  test(protocol + ' preserves order, credentials, model and the official blocks for stills and videos', async t => {
    let expected;
    const send = mutator(t, (url, headers, body) => {
      const path = protocol === 'chat' ? 'chat/completions' : protocol;
      assert.equal(url, baseUrl + '/' + path);
      if (protocol === 'messages') {
        assert.equal(headers['x-api-key'], key);
        assert.ok(headers['anthropic-version']);
        assert.equal(headers.Authorization, undefined);
        assert.equal(body.max_tokens, 1536);
        assert.ok(body.system);
        const blocks = body.messages[0].content;
        assert.deepEqual(blocks.slice(0, -1), expected.frames.map(frame => ({
          type: 'image', source: { type: 'base64', media_type: 'image/png', data: frame.split(',')[1] },
        })));
        assert.equal(blocks.at(-1).type, 'text');
      } else {
        assert.equal(headers.Authorization, 'Bearer ' + key);
        assert.equal(headers['x-api-key'], undefined);
        if (protocol === 'chat') {
          assert.equal(body.max_completion_tokens, 1536);
          assert.equal(body.messages[0].role, 'system');
          assert.equal(body.messages[1].content[0].type, 'text');
          assert.deepEqual(body.messages[1].content.slice(1), expected.frames.map(url => ({ type: 'image_url', image_url: { url } })));
        } else {
          assert.equal(body.store, false);
          assert.equal(body.max_output_tokens, 1536);
          assert.ok(body.instructions);
          assert.equal(body.input[0].content[0].type, 'input_text');
          assert.deepEqual(body.input[0].content.slice(1), expected.frames.map(image_url => ({ type: 'input_image', image_url, detail: 'auto' })));
        }
      }
      return Response.json(reply[protocol]);
    });
    for (expected of [image, video]) {
      assert.equal(await extractVisionPrompt(channel(protocol), expected, new AbortController().signal), 'A narrow bridge');
    }
    assert.equal(send.mock.callCount(), 2);
  });
}

test('rejects incomplete or empty replies, redacts provider errors and never retries chargeable POSTs', async t => {
  const failures = [
    ['responses', { ...reply.responses, status: 'incomplete' }, 200],
    ['messages', { ...reply.messages, stop_reason: 'max_tokens' }, 200],
    ['chat', { choices: [] }, 200],
    ['chat', { error: { message: 'unsupported model ' + key } }, 429],
    ['messages', { error: { message: 'unsupported model ' + key } }, 503],
  ];
  let current;
  const send = mutator(t, () => Response.json(current[1], { status: current[2] }));
  for (current of failures) {
    await assert.rejects(extractVisionPrompt(channel(current[0]), image, new AbortController().signal), error => {
      assert.ok(!error.message.includes(key));
      if (current[2] !== 200) assert.match(error.message, /unsupported model/);
      return true;
    });
  }
  assert.equal(send.mock.callCount(), failures.length);
});

test('disabled by default, admin only, key stays private, endpoint rotation requires a fresh key', async t => {
  let session = null;
  t.mock.method(require('next-auth/next'), 'getServerSession', async () => session);
  const calls = t.mock.method(global, 'fetch', async () => assert.fail('no provider work expected'));
  assert.equal((await POST(req(payload()))).status, 401);
  session = { user: { id: randomUUID(), role: 'moderator' } };
  assert.equal((await put(channel('chat'))).status, 403);
  assert.equal((await config.GET()).status, 403);
  assert.equal((await POST(req(payload()))).status, 503);
  session.user.role = 'admin';
  assert.equal(await isExtractionEnabled(), false);
  assert.equal((await put({ ...channel('chat'), apiKey: '' })).status, 400);
  assert.equal((await put({ ...channel('chat'), model: 'other' })).status, 400);
  const saved = await put(channel('chat'));
  assert.equal(saved.status, 200);
  assert.equal(await isExtractionEnabled(), true);
  assert.ok(!(await saved.text()).includes(key));
  assert.ok(!(await (await config.GET()).text()).includes(key));
  const all = await legacy.GET(new NextRequest('https://app.invalid/api/chat/models?all=true'));
  assert.equal(all.status, 200);
  assert.ok(!(await all.text()).includes(key));
  assert.equal((await legacy.PUT(req({ id: languageChannelId, apiUrl: 'https://changed.invalid' }, 'PUT'))).status, 400);
  assert.equal((await put({ ...channel('messages'), apiKey: '', baseUrl: 'https://other.invalid' })).status, 400);
  assert.equal((await put({ ...channel('responses'), apiKey: '', enabled: false })).status, 200);
  assert.deepEqual(await getLanguageChannel(), { ...channel('responses'), enabled: false });
  assert.equal(await isExtractionEnabled(), false);
  assert.equal((await POST(req(payload()))).status, 503);
  assert.equal(calls.mock.callCount(), 0);
});

test('one free extraction, durable deduplication, no user media cards, one in flight, bounded by account', async t => {
  const session = { user: { id: randomUUID(), role: 'admin' } };
  t.mock.method(require('next-auth/next'), 'getServerSession', async () => session);
  assert.equal((await put(channel('chat'))).status, 200);
  const db = getAdapter();
  const user = session.user;
  await db.execute('INSERT INTO users (id, email, password, name, role, balance, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
    [user.id, user.id + '@example.test', 'fixture', 'fixture', 'user', 0, Date.now(), Date.now()]);
  user.role = 'user';
  let release, start;
  const waiting = new Promise(resolve => { start = resolve; });
  const send = mutator(t, async () => {
    start();
    await new Promise(resolve => { release = resolve; });
    return Response.json(reply.chat);
  });
  const input = payload(video);
  const first = POST(req(input));
  await Promise.race([waiting, first.then(r => assert.fail('unexpected status ' + r.status))]);
  assert.equal((await POST(req(payload()))).status, 429);
  release();
  const res = await first;
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('cache-control'), 'no-store');
  assert.deepEqual((await res.json()).data, { cost: 0, prompt: 'A narrow bridge' });
  assert.equal((await POST(req(input))).status, 409);
  assert.equal((await POST(req({ ...input, ...image, seconds: undefined }))).status, 409);
  for (let i = 0; i < 2; i++) assert.equal((await POST(req(payload({ ...image, frames: [] })))).status, 400);
  const limit = await POST(req(payload()));
  assert.equal(limit.status, 429);
  assert.ok(Number(limit.headers.get('Retry-After')) > 0);
  assert.equal(send.mock.callCount(), 1);
  assert.deepEqual(await getUserGenerations(user.id, 10, 0, { kind: 'all', status: 'feed' }), []);
  const [rows] = await db.execute('SELECT * FROM generations WHERE user_id = ?', [user.id]);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].status, 'completed');
  assert.equal(rows[0].cost, 0);
  assert.equal(rows[0].balance_precharged, 0);
  assert.ok(!JSON.stringify(rows).includes('base64'));
  const [accounts] = await db.execute('SELECT balance FROM users WHERE id = ?', [user.id]);
  assert.equal(accounts[0].balance, 0);
});

test('five successful prompts per account per minute, sixth does not reach the provider', async t => {
  const owner = randomUUID();
  const user = { id: owner, role: 'admin' };
  t.mock.method(require('next-auth/next'), 'getServerSession', async () => ({ user }));
  assert.equal((await put(channel('responses'))).status, 200);
  user.role = 'user';
  const send = mutator(t, () => Response.json(reply.responses));
  let now = Date.now();
  t.mock.method(Date, 'now', () => now);
  for (let i = 0; i < 5; i++) {
    const result = await POST(req(payload(i % 2 ? video : image)));
    assert.equal(result.status, 200);
    assert.equal((await result.json()).data.cost, 0);
  }
  now += 59_000;
  const rejected = await POST(req(payload()));
  assert.equal(rejected.status, 429);
  assert.equal(rejected.headers.get('Retry-After'), '1');
  assert.equal(send.mock.callCount(), 5);
  user.id = randomUUID();
  assert.equal((await POST(req(payload()))).status, 200);
  user.id = owner;
  now += 1_001;
  assert.equal((await POST(req(payload()))).status, 200);
  assert.equal(send.mock.callCount(), 7);
});

test('failed analysis remains free, reports safe HTTP details and does not replay on a busy provider', async t => {
  const user = { id: randomUUID(), role: 'admin' };
  t.mock.method(require('next-auth/next'), 'getServerSession', async () => ({ user }));
  assert.equal((await put(channel('messages'))).status, 200);
  const send = mutator(t, () => Response.json({ error: { message: 'Capacity reached ' + key } }, { status: 503 }));
  const response = await POST(req(payload()));
  assert.equal(response.status, 503);
  assert.ok(Number(response.headers.get('Retry-After')) > 0);
  const text = await response.text();
  assert.match(text, /Capacity reached/);
  assert.ok(!text.includes(key));
  assert.equal(send.mock.callCount(), 1);
  const [rows] = await getAdapter().execute('SELECT status, cost, error_message FROM generations WHERE user_id = ?', [user.id]);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].status, 'failed');
  assert.equal(rows[0].cost, 0);
  assert.ok(!rows[0].error_message.includes(key));
});
