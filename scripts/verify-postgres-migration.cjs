// node --test scripts/verify-postgres-migration.cjs
// A local PostgreSQL transaction can also use a schema TSV via SANHUB_TEST_COLUMNS.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { randomUUID } = require('node:crypto');
const { TABLES, databaseOptions, migrate, parseOptions } = require('./migrate-postgres.cjs');

const options = { database: 'sanhub_migration' };
const excluded = { ...options, excludeGenerations: true };
const secret = randomUUID();
const hugeTime = '9007199254740993';
const sourceTypes = {
  varchar: 'varchar', enum: 'text', text: 'text', longtext: 'text', bigint: 'int8',
  int: 'int4', tinyint: 'int2', mediumblob: 'bytea', double: 'float8',
};

function schema(tsv) {
  const columns = [];
  function column(table_name, column_name, data_type, key_position) {
    columns.push({ table_name, column_name, data_type, key_position, engine: 'InnoDB' });
  }
  if (tsv) {
    for (const entry of readFileSync(tsv, 'utf8').replace(/^\ufeff/, '').split(/\r?\n/)) {
      const [table, name, type, , key] = entry.split('\t');
      if (table && table !== 'KEY') {
        column(table, name, type.split('(')[0], key === 'PRI' ? (name === 'asset_index' ? 2 : 1) : null);
      }
    }
    return columns;
  }
  for (const table of TABLES) {
    if (table === 'generation_reference_assets') {
      column(table, 'generation_id', 'varchar', 1);
      column(table, 'asset_index', 'tinyint', 2);
      column(table, 'body', 'mediumblob', null);
    } else {
      column(table, 'id', table === 'system_config' ? 'int' : 'varchar', 1);
    }
  }
  for (const name of ['password', 'email', 'role', 'name']) column('users', name, 'varchar', null);
  column('users', 'disabled', 'tinyint', null);
  column('users', 'balance', 'int', null);
  column('users', 'created_at', 'bigint', null);
  column('system_config', 'image_storage_buckets', 'longtext', null);
  column('generations', 'result_url', 'longtext', null);
  return columns;
}

function data(columns) {
  const state = {};
  for (const table of TABLES) {
    const row = {};
    for (const field of columns.filter((item) => item.table_name === table)) {
      const value = { varchar: 'item', enum: 'user', text: '', longtext: null, bigint: hugeTime,
        int: 1, tinyint: 0, mediumblob: Buffer.alloc(0), double: 0.7 }[field.data_type];
      row[field.column_name] = value;
    }
    state[table] = [row];
  }
  state.users = Array.from({ length: 131 }, (_, n) => ({
    ...state.users[0], id: 'u-' + n, email: 'u' + n + '@example.test', role: n ? 'user' : 'admin',
    name: 'user \ud83d\ude80 \u4e2d\u6587  ', balance: n, password: secret, disabled: n % 2,
  }));
  state.agents[0].system_prompt = 'system';
  state.chat_messages[0].content = 'text';
  state.system_config[0].image_storage_buckets = ' {\r\n  "opaque" : ["' + secret + '", 42] } ';
  state.generations[0].type = 'sora-image';
  state.generations[0].status = 'completed';
  state.generations[0].result_url = 'file:old-file.png';
  state.character_cards[0].status = 'failed';
  state.generation_reference_assets = [0, 1, 2].map((i) => ({
    ...state.generation_reference_assets[0], generation_id: 'item', asset_index: i,
    body: i ? Buffer.from([0, 255, i]) : Buffer.alloc(0),
  }));
  return state;
}

function readRows(sql, params, state, mysql) {
  const name = sql.match(/ FROM (?:public\.)?[`"]([a-z_]+)[`"]/)[1];
  const rows = state[name];
  if (sql.includes('COUNT(*)')) return [{ total: String(rows.length) }];
  const keys = sql.match(/ORDER BY (.+) LIMIT/)[1].replace(/[`"]/g, '').split(',');
  const sorted = mysql ? rows : [...rows].reverse();
  const start = params.length ? sorted.findIndex((row) => keys.every((key, i) => row[key] === params[i])) + 1 : 0;
  assert.equal(sql.includes(' WHERE '), Boolean(params.length));
  if (params.length) assert.ok(start > 0);
  return sorted.slice(start, start + Number(sql.match(/LIMIT (\d+)/)[1]));
}

function fixture(columns = schema()) {
  const state = data(columns);
  const source = {
    calls: [],
    async query(sql) {
      this.calls.push(sql);
      assert.match(sql, /^(SET TRANSACTION|START TRANSACTION|ROLLBACK)/);
    },
    async execute(sql, params = []) {
      this.calls.push(sql);
      if (sql.includes('information_schema.COLUMNS')) return [columns];
      return [readRows(sql, params, state, true)];
    },
  };
  const target = {
    state: null, calls: [], occupied: false, lock: true,
    async query(sql, params = []) {
      this.calls.push(sql);
      if (sql.includes('current_database()')) return { rows: [{ name: options.database, encoding: 'UTF8' }] };
      if (sql.includes('pg_try_advisory_xact_lock')) return { rows: [{ acquired: this.lock }] };
      if (sql.includes('AS occupied')) return { rows: [{ occupied: this.occupied }] };
      if (sql.includes('pg_catalog.pg_attribute')) {
        return { rows: columns.map((row) => ({ ...row, data_type: sourceTypes[row.data_type] })).reverse() };
      }
      if (sql.startsWith('INSERT')) {
        const [, name, names] = sql.match(/INSERT INTO public\."(\w+)" \(([^)]+)\)/);
        const fields = names.replace(/"/g, '').split(',');
        const rows = this.state[name];
        for (let i = 0; i < params.length; i += fields.length) {
          const row = Object.fromEntries(fields.map((key, j) => [key, params[i + j]]));
          if (this.transform) this.transform(name, row);
          rows.push(row);
        }
        return { rowCount: params.length / fields.length };
      }
      if (sql.startsWith('SELECT')) return { rows: readRows(sql, params, this.state, false) };
      if (sql === 'ROLLBACK' && !this.occupied) this.state = null;
      if (sql === 'COMMIT') this.occupied = true;
      return { rows: [] };
    },
  };
  const initialize = async (db) => { db.state = Object.fromEntries(TABLES.map((table) => [table, []])); };
  return { source, target, initialize, state };
}

test('CLI requires explicit connection settings, never accepts a maintenance database or unknown flags', () => {
  assert.deepEqual(parseOptions([]), { verify: false, excludeGenerations: false });
  assert.deepEqual(parseOptions(['--exclude-generations', '--verify']), { verify: true, excludeGenerations: true });
  assert.throws(() => parseOptions(['--overwrite']), /invalid arguments/);
  assert.throws(() => databaseOptions({}), /MYSQL_HOST/);
  const env = {
    MYSQL_HOST: 'localhost', MYSQL_USER: 'user', MYSQL_DATABASE: 'source', MYSQL_PASSWORD: secret,
    PGHOST: 'localhost', PGUSER: 'user', PGDATABASE: 'target', PGPASSWORD: secret,
  };
  const config = databaseOptions(env);
  assert.equal(config.source.bigNumberStrings, true);
  assert.equal(config.source.dateStrings, true);
  assert.equal(config.source.port, 3306);
  assert.equal(config.target.port, 5432);
  assert.throws(() => databaseOptions({ ...env, PGDATABASE: 'postgres' }), /maintenance/);
});

test('full migration preserves binary, large integers and accounts across different row/column orders', async () => {
  const { source, target, initialize, state } = fixture();
  const report = await migrate(source, target, options, initialize);
  assert.equal(report.tables.length, 18);
  assert.equal(report.tables.every((table) => !table.skipped && table.sourceHash === table.targetHash), true);
  assert.equal(target.state.users.length, 131);
  assert.deepEqual(target.state.users[0], state.users[0]);
  assert.equal(target.state.users[0].created_at, hugeTime);
  assert.deepEqual(target.state.generation_reference_assets, state.generation_reference_assets);
  assert.deepEqual(target.state.system_config, state.system_config);
  assert.equal(source.calls[1], 'START TRANSACTION WITH CONSISTENT SNAPSHOT, READ ONLY');
  assert.equal(source.calls.at(-1), 'ROLLBACK');
  assert.equal(target.calls.at(-1), 'COMMIT');
  assert.equal(JSON.stringify([...source.calls, ...target.calls, report]).includes(secret), false);
  assert.ok(source.calls.some((sql) => sql.includes('WHERE (`generation_id`,`asset_index`) > (?,?)')));
  assert.ok(target.calls.some((sql) => sql.includes('WHERE ("id") > ($1)')));
});

test('explicit exclusion skips only outputs and reference assets; verify is read-only and requires empty skipped tables', async () => {
  const { source, target, initialize, state } = fixture();
  const result = await migrate(source, target, excluded, initialize);
  assert.deepEqual(result.tables.filter((item) => item.skipped).map((item) => [item.table, item.sourceRows, item.targetRows]),
    [['generations', 1, 0], ['generation_reference_assets', 3, 0]]);
  assert.equal(result.tables.filter((item) => !item.skipped && item.sourceHash === item.targetHash).length, 16);
  assert.equal(source.calls.some((sql) => /FROM `generation/.test(sql) && !sql.includes('COUNT(*)')), false);
  assert.deepEqual(target.state.users, state.users);
  target.calls = [];
  const verified = await migrate(source, target, { ...excluded, verify: true }, () => assert.fail('unexpected DDL'));
  assert.deepEqual(verified.tables, result.tables);
  assert.match(target.calls[0], /READ ONLY/);
  assert.ok(target.calls.every((sql) => !/INSERT|UPDATE|DELETE|CREATE|DROP|COMMIT/.test(sql)));
  target.state.generations.push({ id: 'unexpected' });
  await assert.rejects(migrate(source, target, { ...excluded, verify: true }), /generations row count mismatch/);
});

test('an occupied target or concurrent migration aborts before DDL', async () => {
  for (const blocked of [{ occupied: true }, { lock: false }]) {
    const { source, target } = fixture();
    Object.assign(target, blocked);
    await assert.rejects(migrate(source, target, options, () => assert.fail('unexpected DDL')),
      /target database is not empty|concurrent migration/);
    assert.equal(target.calls.at(-1), 'ROLLBACK');
    assert.equal(source.calls.at(-1), 'ROLLBACK');
  }
});

test('field differences and driver errors roll back everything without logging private data', async () => {
  for (const field of ['password', 'balance', 'role', 'created_at', 'body', 'image_storage_buckets', 'driver']) {
    const { source, target, initialize } = fixture();
    target.transform = (name, row) => {
      if (field === 'driver') throw new Error(secret);
      if (field in row) row[field] = field === 'body' ? Buffer.from([1]) : 'modified';
    };
    await assert.rejects(migrate(source, target, options, initialize), (error) =>
      !String(error).includes(secret) && /digest mismatch|table users failed/.test(error.message));
    assert.equal(target.calls.at(-1), 'ROLLBACK');
    assert.equal(target.state, null);
    assert.equal(source.calls.at(-1), 'ROLLBACK');
  }
});

test('unknown source tables, nontransactional storage and missing primary keys fail closed', async () => {
  for (const risk of ['unknown', 'engine', 'key']) {
    const columns = schema();
    if (risk === 'unknown') columns.push({ ...columns[0], table_name: 'unexpected' });
    if (risk === 'engine') columns[0].engine = 'MyISAM';
    if (risk === 'key') columns[0].key_position = null;
    const { source, target, initialize } = fixture(columns);
    await assert.rejects(migrate(source, target, options, initialize), /unexpected table set|InnoDB|no primary key/);
    assert.equal(target.calls.at(-1), 'ROLLBACK');
  }
});

if (process.env.SANHUB_TEST_COLUMNS) {
  test('local PostgreSQL validates all production columns, DDL rollback, inserts and read-back', async () => {
    assert.equal(process.env.PGHOST, '127.0.0.1');
    assert.equal(process.env.PGDATABASE, options.database);
    const { Client } = require('pg');
    const client = new Client();
    await client.connect();
    try {
      const columns = schema(process.env.SANHUB_TEST_COLUMNS);
      const first = fixture(columns);
      await assert.rejects(migrate(first.source, client, { ...excluded, verify: true }), /unexpected table set/);
      first.state.users[1].id = first.state.users[0].id;
      await assert.rejects(migrate(first.source, client, excluded), (error) =>
        error.message === 'table users failed (23505)' && !error.message.includes(secret));
      const rolledBack = await client.query("SELECT to_regclass('public.users') IS NULL AS empty");
      assert.equal(rolledBack.rows[0].empty, true);
      for (const mode of [options, excluded]) {
        const { source } = fixture(columns);
        const target = {
          query(sql, values) {
            return client.query(sql === 'COMMIT' ? 'ROLLBACK' : sql, values);
          },
        };
        const report = await migrate(source, target, mode);
        assert.equal(report.tables.length, 18);
        assert.equal(report.tables.filter((row) => row.skipped).length, mode.excludeGenerations ? 2 : 0);
        const check = await client.query("SELECT to_regclass('public.users') IS NULL AS empty");
        assert.equal(check.rows[0].empty, true);
      }
    } finally {
      await client.end();
    }
  });
}
