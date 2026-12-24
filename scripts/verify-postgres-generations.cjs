// Set SANHUB_TEST_POSTGRES=1 and PGHOST/PGPORT/PGUSER/PGPASSWORD/PGDATABASE to run on a test server.
require('./load-typescript.cjs');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { generationListColumns, mapGenerationListRow } = require('../lib/db/generation-row');
const { isPostgres } = require('../lib/db-adapter');

test('generation projections exclude upstream permalinks for every dialect', () => {
  const previous = process.env.DB_TYPE;
  try {
    for (const type of ['sqlite', 'mysql', 'postgres', 'postgresql']) {
      process.env.DB_TYPE = type;
      const query = generationListColumns(true, true);
      assert.doesNotMatch(query, /permalink/i);
      assert.equal(isPostgres(), type.startsWith('postgres'));
      if (isPostgres()) {
        assert.match(query, /::json ->> 'modelId'/);
        assert.doesNotMatch(query, /JSON_EXTRACT|JSON_UNQUOTE/);
      } else {
        assert.match(query, /JSON_UNQUOTE\(JSON_EXTRACT/);
      }
      const input = { id: 'sample', type: 'sora-video', result_url: 'local', param_permalink: 'https://private.invalid' };
      const row = mapGenerationListRow(input);
      assert.equal(row.params.previewUrl, '/api/media/sample?preview=1');
      assert.equal('permalink' in row.params, false);
      assert.equal(mapGenerationListRow({ ...input, result_url: '' }).params.previewUrl, undefined);
    }
  } finally {
    if (previous === undefined) delete process.env.DB_TYPE;
    else process.env.DB_TYPE = previous;
  }
});

test('PostgreSQL stores bytes, preserves metadata and searches history without returning provider URLs',
  { skip: process.env.SANHUB_TEST_POSTGRES !== '1' }, async t => {
    process.env.DB_TYPE = 'postgres';
    const { Client } = require('pg');
    const { postgresSql } = require('../lib/db-adapter-postgres');
    const client = new Client();
    await client.connect();
    t.after(async () => {
      try { await client.query('ROLLBACK'); } finally { await client.end(); }
    });
    await client.query('BEGIN');
    await client.query('SET LOCAL search_path TO pg_temp');
    await client.query('SET LOCAL statement_timeout TO 5000');
    await client.query('CREATE TEMP TABLE users(id text PRIMARY KEY, name text, email text)');
    await client.query('CREATE TEMP TABLE image_models(id text PRIMARY KEY, name text)');
    await client.query('CREATE TEMP TABLE generations(' +
      'id text PRIMARY KEY, user_id text, type text, prompt text, status text, params text,' +
      'result_url text, error_message text, cost integer, created_at bigint, updated_at bigint, balance_refunded smallint DEFAULT 0)');
    await client.query("INSERT INTO users VALUES ('u', 'Example', 'a@example.test'), ('v', 'Other', 'b@example.test')");
    await client.query("INSERT INTO image_models VALUES ('model', 'Catalog name')");

    // Serialize calls on this transaction's single connection, including parallel admin reads.
    let tail = Promise.resolve();
    const db = {
      execute(sql, args = []) {
        const task = tail.then(() => client.query(postgresSql(sql), args));
        tail = task.catch(() => {});
        return task.then(({ command, rows, rowCount }) => [command === 'SELECT' ? rows : { affectedRows: rowCount }, {}]);
      },
    };
    t.mock.method(require('../lib/db/ready'), 'ensureDatabase', async () => {});
    t.mock.method(require('../lib/db/connection'), 'getAdapter', () => db);
    const { getUserGenerations, getPendingGenerations } = require('../lib/db/generation-list-reads');
    const { getGenerationMedia, getGenerationStatus } = require('../lib/db/generation-lookup-reads');
    const { getAllGenerations } = require('../lib/db/generations');
    const { updateGenerationProgress } = require('../lib/db/generation-mutations');
    const { createGenerationReferenceAssetsTable, putGenerationReferenceAsset, getGenerationReferenceAsset } =
      require('../lib/db/generation-reference-assets');
    await createGenerationReferenceAssetsTable(db);
    await putGenerationReferenceAsset('a', 0, 'image/jpeg', Buffer.from('first'));
    const bytes = Buffer.from([0, 1, 127, 128, 255]);
    await putGenerationReferenceAsset('a', 0, 'image/webp', bytes);
    assert.deepEqual(await getGenerationReferenceAsset('a', 0), { mimeType: 'image/webp', buffer: bytes });
    assert.equal(await getGenerationReferenceAsset('a', 1), null);

    const state = JSON.stringify({
      modelId: 'model', model: 'Graphite', modelName: 'Sample Model', progress: 7, aspectRatio: '16:9',
      videoId: 'job', videoChannelId: 'provider', permalink: 'https://private.invalid/secret', referenceImages: ['db:0'],
    });
    const insert = 'INSERT INTO generations VALUES (?, ?, ?, ?, ?, ?, ?, NULL, 8, 1, 1, 0)';
    await db.execute(insert, ['a', 'u', 'sora-video', 'Alpha % \u6d4b\u8bd5', 'processing', state, '']);
    await db.execute(insert, ['b', 'u', 'gemini-image', 'Beta', 'completed', '{"modelId":"model"}', 'file:b.png']);
    await db.execute(insert, ['c', 'v', 'sora-video', 'Other %', 'completed', state, 'https://private.invalid/other']);
    await db.execute(insert, ['d', 'u', 'gemini-image', 'Delta', 'processing', '', '']);
    assert.equal((await getGenerationStatus('a')).params.progress, 7);
    await updateGenerationProgress('a', 80.5);
    await updateGenerationProgress('a', 9);
    await updateGenerationProgress('c', 99);
    await updateGenerationProgress('d', 250);
    assert.equal((await getGenerationStatus('a')).params.progress, 80.5);
    assert.equal((await getGenerationStatus('d')).params.progress, 100);
    assert.equal((await getGenerationStatus('b')).params.previewUrl, '/api/media/b?preview=1');
    const states = await client.query('SELECT id, params::json AS meta FROM generations ORDER BY id');
    assert.equal(states.rows[0].meta.progress, 80.5);
    assert.equal(states.rows[0].meta.videoId, 'job');
    assert.equal(states.rows[2].meta.progress, 7);
    assert.equal((await getPendingGenerations('u')).length, 2);
    for (const query of ['%', 'ALPHA', 'graphite', 'sample model', '\u6d4b\u8bd5']) {
      const history = await getUserGenerations('u', 20, 0, { query });
      assert.deepEqual(history.map(row => row.id), ['a']);
      assert.equal(history[0].params.aspectRatio, '16:9');
      assert.deepEqual(history[0].params.referenceImages, ['/api/media/a?input=0']);
      assert.equal(JSON.stringify(history).includes('private.invalid'), false);
    }
    const media = await getGenerationMedia('a');
    assert.equal(media.videoChannelId, 'provider');
    assert.deepEqual(media.referenceImages, ['db:0']);
    const admin = await getAllGenerations({ search: 'EXAMPLE', userId: 'u', type: 'image', status: 'completed' });
    assert.equal(admin.total, 1);
    assert.equal(admin.generations[0].params.modelName, 'Catalog name');
    assert.equal(admin.generations[0].resultUrl, '/api/media/b');
    assert.equal(admin.generations[0].balanceRefunded, false);
    await client.query("INSERT INTO generations (id,user_id,type,status,error_message,balance_refunded) " +
      "VALUES ('e','u','sora-video','failed','upstream timeout',1)");
    const failed = await getAllGenerations({ status: 'failed' });
    assert.equal(failed.generations[0].balanceRefunded, true);
    assert.equal(failed.generations[0].errorMessage, 'upstream timeout');
    assert.equal((await getGenerationStatus('e')).errorMessage, 'upstream timeout');
  });
