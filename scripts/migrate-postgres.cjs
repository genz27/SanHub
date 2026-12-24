// Run from the application image, with all writers stopped until --verify succeeds.
// node scripts/migrate-postgres.cjs [--verify] [--exclude-generations]
const { createHash } = require('node:crypto');
const { existsSync } = require('node:fs');
const { join } = require('node:path');

const TABLES = [
  'users', 'system_config', 'image_channels', 'image_models', 'video_channels', 'video_models',
  'invite_codes', 'redemption_codes', 'chat_models', 'chat_sessions', 'chat_messages',
  'agents', 'agent_sessions', 'agent_messages', 'character_cards', 'workspaces',
  'generations', 'generation_reference_assets',
];
const GENERATION_TABLES = new Set(['generations', 'generation_reference_assets']);

const MYSQL_COLUMNS = `
  SELECT c.TABLE_NAME AS table_name, c.COLUMN_NAME AS column_name, c.DATA_TYPE AS data_type,
         t.ENGINE AS engine, k.ORDINAL_POSITION AS key_position
    FROM information_schema.COLUMNS c
    JOIN information_schema.TABLES t USING (TABLE_SCHEMA, TABLE_NAME)
    LEFT JOIN information_schema.KEY_COLUMN_USAGE k
      ON k.TABLE_SCHEMA = c.TABLE_SCHEMA AND k.TABLE_NAME = c.TABLE_NAME
     AND k.COLUMN_NAME = c.COLUMN_NAME AND k.CONSTRAINT_NAME = 'PRIMARY'
   WHERE c.TABLE_SCHEMA = DATABASE() AND t.TABLE_TYPE = 'BASE TABLE'`;

const POSTGRES_COLUMNS = `
  SELECT c.relname AS table_name, a.attname AS column_name, t.typname AS data_type,
         array_position(k.conkey, a.attnum) AS key_position
    FROM pg_catalog.pg_class c
    JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
    JOIN pg_catalog.pg_attribute a ON a.attrelid = c.oid
    JOIN pg_catalog.pg_type t ON t.oid = a.atttypid
    LEFT JOIN pg_catalog.pg_constraint k ON k.conrelid = c.oid AND k.contype = 'p'
   WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p') AND a.attnum > 0 AND NOT a.attisdropped`;

// Reject existing tables even when empty, plus custom schemas, views, functions and types.
const EMPTY_TARGET = `
  SELECT EXISTS (
    SELECT 1 FROM pg_catalog.pg_namespace
      WHERE nspname !~ '^pg_' AND nspname NOT IN ('information_schema', 'public')
    UNION ALL SELECT 1 FROM pg_catalog.pg_class WHERE relnamespace = 'public'::regnamespace
    UNION ALL SELECT 1 FROM pg_catalog.pg_proc WHERE pronamespace = 'public'::regnamespace
    UNION ALL SELECT 1 FROM pg_catalog.pg_type WHERE typnamespace = 'public'::regnamespace
    UNION ALL SELECT 1 FROM pg_catalog.pg_largeobject_metadata
    UNION ALL SELECT 1 FROM pg_catalog.pg_extension WHERE extname <> 'plpgsql'
  ) AS occupied`;

const TYPES = {
  varchar: ['varchar', 'text'], enum: ['text', 'varchar'], text: ['text'], longtext: ['text'],
  tinyint: ['int2', 'int4'], int: ['int4', 'int8'], bigint: ['int8'], double: ['float8'],
  mediumblob: ['bytea'], blob: ['bytea'],
};

class MigrationError extends Error {}
function check(condition, message) {
  if (!condition) throw new MigrationError(message);
}

function parseOptions(args) {
  check(args.every((arg) => ['--verify', '--exclude-generations'].includes(arg)), 'invalid arguments');
  return { verify: args.includes('--verify'), excludeGenerations: args.includes('--exclude-generations') };
}

function databaseOptions(env) {
  function required(key) {
    check(typeof env[key] === 'string' && env[key].length > 0, `missing ${key}`);
    return env[key];
  }
  function port(key, fallback) {
    const value = Number(env[key] || fallback);
    check(Number.isInteger(value) && value > 0 && value <= 65535, `invalid ${key}`);
    return value;
  }
  const source = {
    host: required('MYSQL_HOST'), port: port('MYSQL_PORT', 3306), database: required('MYSQL_DATABASE'),
    user: required('MYSQL_USER'), password: required('MYSQL_PASSWORD'), charset: 'utf8mb4',
    supportBigNumbers: true, bigNumberStrings: true, dateStrings: true, connectTimeout: 15000,
  };
  const target = {
    host: required('PGHOST'), port: port('PGPORT', 5432), database: required('PGDATABASE'),
    user: required('PGUSER'), password: required('PGPASSWORD'), connectionTimeoutMillis: 15000,
    application_name: 'sanhub-migration',
  };
  check(!/^(postgres|template[01])$/i.test(target.database), 'refusing PostgreSQL maintenance database');
  return { source, target };
}

function tablePlans(from, to) {
  for (const rows of [from, to]) {
    const names = new Set(rows.map((row) => row.table_name));
    check(names.size === TABLES.length && TABLES.every((name) => names.has(name)), 'unexpected table set');
  }
  return TABLES.map((name) => {
    const source = from.filter((row) => row.table_name === name);
    const target = to.filter((row) => row.table_name === name);
    check(source.every((row) => row.engine === 'InnoDB'), `${name} requires InnoDB`);
    check(source.length === target.length, `${name} column count mismatch`);
    for (const row of source) {
      const column = target.find((t) => t.column_name === row.column_name);
      check(/^[a-z_][a-z0-9_]*$/.test(row.column_name) && column &&
        TYPES[row.data_type]?.includes(column.data_type) &&
        Number(row.key_position) === Number(column.key_position), `${name} incompatible columns or primary key`);
    }
    const keys = source.filter((row) => row.key_position != null)
      .sort((a, b) => a.key_position - b.key_position).map((row) => row.column_name);
    check(keys.length > 0, `${name} has no primary key`);
    const columns = source.map((row) => row.column_name).sort();
    const binary = new Set(target.filter((row) => row.data_type === 'bytea').map((row) => row.column_name));
    const large = source.some((row) => row.data_type === 'longtext');
    const limit = binary.size || name === 'generations' ? 1 : large ? 8 : 128;
    return { name, columns, keys, binary, limit };
  });
}

// Length framing preserves NULL, empty strings, binary data and embedded delimiters.
function rowDigest(row, plan) {
  const hash = createHash('sha256');
  for (const key of plan.columns) {
    const value = row[key];
    if (value === null) {
      hash.update('N');
      continue;
    }
    const binary = plan.binary.has(key);
    check(binary ? Buffer.isBuffer(value) :
      typeof value === 'string' || (typeof value === 'number' && Number.isFinite(value)) ||
      typeof value === 'bigint', `${plan.name} unexpected field representation`);
    const content = binary ? value : String(value);
    hash.update((binary ? 'B' : 'T') + Buffer.byteLength(content) + ':');
    hash.update(content);
  }
  return hash.digest();
}

async function insertPage(target, plan, rows) {
  const values = [];
  const groups = rows.map((row) => '(' + plan.columns.map((key) => '$' + values.push(row[key])).join(',') + ')');
  const columns = plan.columns.map((key) => `"${key}"`).join(',');
  const sql = `INSERT INTO public."${plan.name}" (${columns}) VALUES ${groups.join(',')}`;
  const result = await target.query(sql, values);
  check(result.rowCount === rows.length, `${plan.name} incomplete insert`);
}

async function countRows(client, plan, mysql) {
  const table = mysql ? `\`${plan.name}\`` : `public."${plan.name}"`;
  const query = `SELECT COUNT(*) AS total FROM ${table}`;
  const rows = mysql ? (await client.execute(query))[0] : (await client.query(query)).rows;
  const count = Number(rows[0].total);
  check(Number.isSafeInteger(count) && count >= 0, `${plan.name} invalid row count`);
  return count;
}

async function scan(client, plan, mysql, count, writer) {
  const quote = mysql ? (name) => '`' + name + '`' : (name) => '"' + name + '"';
  const columns = plan.columns.map(quote).join(',');
  const keys = plan.keys.map(quote).join(',');
  const bind = plan.keys.map((_, i) => mysql ? '?' : '$' + (i + 1)).join(',');
  const table = (mysql ? '' : 'public.') + quote(plan.name);
  const digests = [];
  let cursor = [];
  while (digests.length < count) {
    const after = cursor.length ? ` WHERE (${keys}) > (${bind})` : '';
    const sql = `SELECT ${columns} FROM ${table}${after} ORDER BY ${keys} LIMIT ${plan.limit}`;
    const rows = mysql ? (await client.execute(sql, cursor))[0] : (await client.query(sql, cursor)).rows;
    check(rows.length > 0 && digests.length + rows.length <= count, `${plan.name} inconsistent pagination`);
    for (const row of rows) digests.push(rowDigest(row, plan));
    if (writer) await insertPage(writer, plan, rows);
    cursor = plan.keys.map((key) => rows.at(-1)[key]);
  }
  // Native string collations differ. Sort fixed-width digests including the primary key,
  // never the payloads, so a different scan order produces the same table digest.
  const hash = createHash('sha256').update(JSON.stringify([plan.name, plan.columns, count]));
  for (const digest of digests.sort(Buffer.compare)) hash.update(digest);
  return hash.digest('hex');
}

async function compareTable(source, target, plan, options) {
  const sourceRows = await countRows(source, plan, true);
  const skipped = options.excludeGenerations && GENERATION_TABLES.has(plan.name);
  const sourceHash = skipped ? null :
    await scan(source, plan, true, sourceRows, options.verify ? null : target);
  const targetRows = await countRows(target, plan, false);
  check(targetRows === (skipped ? 0 : sourceRows), `${plan.name} row count mismatch`);
  const targetHash = await scan(target, plan, false, targetRows);
  check(skipped || sourceHash === targetHash, `${plan.name} digest mismatch`);
  return { table: plan.name, sourceRows, targetRows, skipped: Boolean(skipped), sourceHash, targetHash };
}

async function createSchema(target) {
  if (!existsSync(join(__dirname, '../lib/db/postgres-schema.js'))) require('./load-typescript.cjs');
  const { createPostgresSchema } = require('../lib/db/postgres-schema');
  await createPostgresSchema({
    execute: async (sql) => {
      const result = await target.query(sql);
      return [result.rows ?? [], result.fields];
    },
  });
}

function safeError(error, stage) {
  if (error instanceof MigrationError) return error;
  const code = String(error?.code || '');
  const suffix = /^(?:[0-9][A-Z0-9]{4}|ER_[A-Z_]+|ECONNREFUSED|ETIMEDOUT|ENOTFOUND)$/.test(code)
    ? ` (${code})` : '';
  return new MigrationError(`${stage} failed${suffix}`);
}

async function migrate(source, target, options, initialize = createSchema) {
  let stage = 'snapshot';
  let sourceActive = false;
  let targetActive = false;
  try {
    await source.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ');
    await source.query('START TRANSACTION WITH CONSISTENT SNAPSHOT, READ ONLY');
    sourceActive = true;
    stage = 'target preflight';
    await target.query(options.verify ? 'BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY' : 'BEGIN');
    targetActive = true;
    await target.query('SET LOCAL search_path = public');
    const identity = (await target.query("SELECT current_database() AS name, current_setting('server_encoding') AS encoding")).rows[0];
    check(identity.name === options.database && !/^(postgres|template[01])$/i.test(identity.name) &&
      identity.encoding === 'UTF8', 'invalid target database');
    if (!options.verify) {
      const lock = await target.query(
        "SELECT pg_try_advisory_xact_lock(hashtext(current_schema()), hashtext('sanhub.schema')) AS acquired"
      );
      check(lock.rows[0].acquired === true, 'concurrent migration');
      check((await target.query(EMPTY_TARGET)).rows[0].occupied === false, 'target database is not empty');
      stage = 'schema creation';
      await initialize(target);
    }
    stage = 'schema comparison';
    const [from] = await source.execute(MYSQL_COLUMNS);
    const { rows: to } = await target.query(POSTGRES_COLUMNS);
    const plans = tablePlans(from, to);
    const tables = [];
    for (const plan of plans) {
      stage = `table ${plan.name}`;
      tables.push(await compareTable(source, target, plan, options));
    }
    stage = 'snapshot release';
    await source.query('ROLLBACK');
    sourceActive = false;
    stage = 'target commit';
    await target.query(options.verify ? 'ROLLBACK' : 'COMMIT');
    targetActive = false;
    return { mode: options.verify ? 'verify' : 'import', tables };
  } catch (error) {
    const results = await Promise.allSettled([
      targetActive && target.query('ROLLBACK'),
      sourceActive && source.query('ROLLBACK'),
    ]);
    if (results.some((item) => item.status === 'rejected')) throw new MigrationError('rollback could not be confirmed');
    throw safeError(error, stage);
  }
}

async function main() {
  const options = parseOptions(process.argv.slice(2));
  const config = databaseOptions(process.env);
  const mysql = require('mysql2/promise');
  const { Client } = require('pg');
  const target = new Client(config.target);
  // Both drivers can emit idle connection errors outside a query. Do not let
  // EventEmitter print raw server diagnostics. The next operation will reject.
  const onDisconnect = () => { process.exitCode = 1; };
  target.on('error', onDisconnect);
  let source;
  try {
    source = await mysql.createConnection(config.source);
    source.on('error', onDisconnect);
    await target.connect();
    const report = await migrate(source, target, { ...options, database: config.target.database });
    process.stdout.write(JSON.stringify(report) + '\n');
  } finally {
    await Promise.allSettled([source?.end(), target.end()]);
  }
}

if (require.main === module) {
  main().catch((error) => {
    process.stderr.write('Migration failed: ' + safeError(error, 'connection').message + '\n');
    process.exitCode = 1;
  });
}

module.exports = { TABLES, databaseOptions, migrate, parseOptions };
