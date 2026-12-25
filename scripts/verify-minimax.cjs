// Run with node --test scripts/verify-minimax.cjs. No external requests.
require('./load-typescript.cjs');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { test } = require('node:test');
const { generateMinimaxVideo } = require('../lib/minimax-video');
const { nativeApi } = require('../lib/native-api');

const base = 'https://mock.invalid/prefix/v2';
const prompt = 'test lighthouse';
const body = {
  model: 'MiniMax-H3', resolution: '768P', duration: 5, ratio: '16:9',
  content: [{ type: 'text', text: prompt }],
};
const created = { task_id: 'job-1' };
const ready = { task: {
  id: 'job-1', modality: 'video', status: 'succeeded',
  content: { url: 'https://other.invalid/content?token=untrusted' },
} };
const query = base + '/query/video_generation/job-1';
const download = base + '/videos/job-1/content';

function fixture(t, ...responses) {
  const calls = [];
  t.mock.method(global, 'fetch', async (url, init) => {
    calls.push({ url, ...init });
    const response = responses.shift();
    assert.ok(response, 'unexpected upstream request');
    return response instanceof Response ? response : Response.json(response);
  });
  const api = nativeApi({
    id: randomUUID(), type: 'minimax', baseUrl: base, apiKey: 'fixture-one,fixture-two',
  }, 'video', prompt);
  return { api, calls };
}

function skipWaits(t) {
  const delays = [];
  t.mock.method(global, 'setTimeout', (callback, ms) => {
    delays.push(ms);
    queueMicrotask(callback);
  });
  return delays;
}

test('H3 submits once, polls every 5-10 seconds and streams from the configured origin with the same key', async t => {
  const video = new Response('mp4', { headers: { 'Content-Type': 'video/mp4' } });
  const { api, calls } = fixture(t, created, { task: { status: 'queued' } },
    { task: { status: 'running', progress: 44 } }, { task: { status: 'running', progress: 104 } }, ready, video);
  const delays = skipWaits(t);
  const progress = [];
  const result = await generateMinimaxVideo(api, body, value => progress.push(value));
  assert.equal(result, video);
  assert.equal(result.bodyUsed, false);
  assert.equal(await result.text(), 'mp4');
  assert.deepEqual(progress, [44, 99]);
  assert.equal(delays.length, 3);
  assert.ok(delays.every(ms => ms >= 5_000 && ms <= 10_000));
  assert.deepEqual(calls.map(c => c.url), [base + '/video_generation', query, query, query, query, download]);
  assert.deepEqual(calls.map(c => c.method), ['POST', 'GET', 'GET', 'GET', 'GET', 'GET']);
  assert.deepEqual(JSON.parse(calls[0].body), body);
  assert.equal(calls[0].headers['Content-Type'], 'application/json');
  assert.ok(calls.every(c => c.headers.Authorization === 'Bearer fixture-one' && c.redirect === 'error'));
});

test('H3 accepts flat results, keeps opaque IDs in a single segment, retries only reads', async t => {
  const id = 'job:+1';
  const video = new Response('mp4');
  const { api, calls } = fixture(t, { task_id: id }, new Response(null, { status: 503 }),
    new Response(null, { status: 429, headers: { 'Retry-After': '5' } }), { status: 'succeeded', id }, video);
  const delays = skipWaits(t);
  assert.equal(await generateMinimaxVideo(api, { ...body, response_format: 'flat' }), video);
  assert.equal(delays.length, 2);
  assert.ok(delays[0] > 0);
  assert.equal(delays[1], 5_000);
  assert.equal(calls.filter(c => c.method === 'POST').length, 1);
  assert.ok(calls.slice(1, 4).every(c => c.url === base + '/query/video_generation/job%3A%2B1'));
  assert.equal(calls[4].url, base + '/videos/job%3A%2B1/content');
});

test('H3 creation is never replayed on a temporary failure', async t => {
  const { api, calls } = fixture(t, Response.json({ error: { message: 'busy' } }, { status: 503 }));
  await assert.rejects(generateMinimaxVideo(api, body), /HTTP 503/);
  assert.equal(calls.length, 1);
});

test('H3 invalid task IDs cannot trigger a status request', async t => {
  const ids = [undefined, 123, {}, '', ' ', '.', '..'];
  const { api, calls } = fixture(t, ...ids.map(task_id => ({ task_id })));
  for (let i = 0; i < ids.length; i++) {
    await assert.rejects(generateMinimaxVideo(api, body), /Missing video job ID/);
  }
  assert.equal(calls.length, ids.length);
  assert.ok(calls.every(c => c.method === 'POST'));
});

test('H3 nested errors preserve the code and remove prompt, key and signed URLs', async t => {
  const { api, calls } = fixture(t, created, { task: { status: 'failed', error: {
    code: '1001', message: 'queue_timeout fixture-one ' + prompt + ' https://other.invalid/?token=untrusted',
  } } });
  await assert.rejects(generateMinimaxVideo(api, body), error => {
    assert.equal(error.name, 'ProviderError');
    assert.match(error.message, /queue_timeout/);
    assert.match(error.message, /1001/);
    assert.doesNotMatch(error.message, /fixture|lighthouse|other.invalid|untrusted/);
    return true;
  });
  assert.equal(calls.length, 2);
});

test('H3 cancellation, unexpected status, task and modality never download or start a new job', async t => {
  const tasks = [{ status: 'cancelled' }, { status: 'unknown' }, { status: 'succeeded', id: 'other' },
    { status: 'succeeded', modality: 'text' }];
  const { api, calls } = fixture(t, ...tasks.flatMap(task => [created, { task }]));
  for (let i = 0; i < tasks.length; i++) {
    await assert.rejects(generateMinimaxVideo(api, body), { name: 'ProviderError' });
  }
  assert.deepEqual(calls.map(c => c.url), tasks.flatMap(() => [base + '/video_generation', query]));
});

test('H3 rejects JSON in place of a finished video', async t => {
  const { api, calls } = fixture(t, created, ready, { error: { message: 'missing artifact' } });
  await assert.rejects(generateMinimaxVideo(api, body), /missing artifact/);
  assert.equal(calls.length, 3);
});

for (const [resolution, minutes] of [['768P', 30], ['2K', 60]]) {
  test('H3 polls through the ' + minutes + '-minute limit for ' + resolution + ' and then stops', async t => {
    const running = { task: { status: 'running' } };
    const { api, calls } = fixture(t, created, running, running);
    let now = 0;
    t.mock.method(Date, 'now', () => now);
    t.mock.method(global, 'setTimeout', callback => {
      now += now === 0 ? minutes * 60_000 : 10_000;
      queueMicrotask(callback);
    });
    await assert.rejects(generateMinimaxVideo(api, { ...body, resolution }), /Media generation timed out/);
    assert.deepEqual(calls.map(c => c.url), [base + '/video_generation', query, query]);
  });
}
