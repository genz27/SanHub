// Optional argument: a before-checkpoint's "files" directory for comparison.
require('./load-typescript.cjs');
const { performance } = require('node:perf_hooks');
const { randomUUID } = require('node:crypto');
const { Worker } = require('node:worker_threads');
const { once } = require('node:events');
const path = require('node:path');
const fs = require('node:fs');

function invalidate(cache, CacheKeys) {
  for (let i = 0; i < 10000; i++) {
    cache.set(CacheKeys.USER_GENERATIONS + 'status:' + randomUUID(), i, 300);
    cache.set(CacheKeys.USER_GENERATIONS + randomUUID() + ':image:feed:24:0', i, 300);
  }
  const times = [];
  for (let i = 0; i < 550; i++) {
    const prefix = CacheKeys.USER_GENERATIONS + randomUUID() + ':';
    cache.set(prefix + 'image:feed:24:0', i, 300);
    const start = performance.now();
    cache.deleteByPrefix(prefix);
    if (i >= 50) times.push((performance.now() - start) * 1000);
    if (cache.get(prefix + 'image:feed:24:0') !== null) throw new Error('invalidation failed');
  }
  times.sort((a, b) => a - b);
  return { unrelatedKeys: cache.stats().size, samples: times.length, unit: 'us', p50: times[250], p95: times[475] };
}

async function contention(SQLiteAdapter) {
  const directory = path.join('artifacts', new Date().toISOString().slice(0,10).replaceAll('-',''), 'native-media');
  fs.mkdirSync(directory, { recursive:true });
  process.env.SQLITE_PATH = path.resolve(directory, randomUUID() + '.sqlite');
  const db = new SQLiteAdapter();
  await db.execute('CREATE TABLE bench (id INTEGER PRIMARY KEY, value INT)');
  // Release the lock from a different thread. The timing probe runs on the main event loop.
  const worker = new Worker(`
    const { parentPort, workerData } = require('node:worker_threads');
    const db = require('better-sqlite3')(workerData);
    db.exec('BEGIN IMMEDIATE');
    parentPort.postMessage('ready');
    setTimeout(() => { db.exec('COMMIT'); db.close(); }, 200);
  `, { eval: true, workerData: process.env.SQLITE_PATH });
  const exit = once(worker, 'exit');
  await once(worker, 'message');
  const start = performance.now();
  const timer = new Promise(resolve => setTimeout(() => resolve(performance.now() - start), 10));
  const [write] = await db.execute('INSERT INTO bench VALUES (?, ?)', [1, 1]);
  const writeMs = performance.now() - start;
  const timerMs = await timer;
  const [read] = await db.execute('SELECT value FROM bench');
  if (read[0]?.value !== 1) throw new Error('missing write');
  await exit;
  await db.close();
  return { lockMs:200, timerTargetMs:10, timerMs, writeMs, affectedRows:write.affectedRows ?? null };
}

async function run(root, label) {
  const { SQLiteAdapter } = require(path.resolve(root,'lib/db-adapter-sqlite.ts'));
  const { cache, CacheKeys } = require(path.resolve(root,'lib/cache.ts'));
  const invalidation = invalidate(cache, CacheKeys);
  const sqlite = await contention(SQLiteAdapter);
  console.log(JSON.stringify({label,invalidation,sqlite}));
}

async function benchmark() {
  if (process.argv[2]) await run(process.argv[2], 'before');
  await run(path.resolve(__dirname,'..'), 'current');
}
benchmark().catch(error => { console.error(error); process.exitCode = 1; });
