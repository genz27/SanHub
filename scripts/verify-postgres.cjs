require('./load-typescript.cjs');
const { test } = require('node:test');
const { randomUUID } = require('node:crypto');
const assert = require('node:assert/strict');
const { postgresSql } = require('../lib/db-adapter-postgres');

test('postgres parameters never replace question marks inside SQL literals', () => {
  assert.equal(postgresSql("SELECT ?, '?', 'it''s ?', ? /* ? */ -- ?\n"), "SELECT $1, '?', 'it''s ?', $2 /* ? */ -- ?\n");
});

test('PostgreSQL admission, refunds, deletion, reference ownership and concurrent code redemption',
  { skip: process.env.SANHUB_TEST_POSTGRES !== '1' }, async t => {
    assert.equal(process.env.PGDATABASE, 'sanhub_test');
    assert.equal(process.env.PGHOST, '127.0.0.1');
    process.env.DB_TYPE = 'postgres';
    process.env.ADMIN_EMAIL = '';
    process.env.ADMIN_PASSWORD = '';
    const { getAdapter } = require('../lib/db/connection');
    const { ensureDatabase } = require('../lib/db/ready');
    const { createUser } = require('../lib/db/user-writes');
    const { verifyPassword } = require('../lib/db/user-credentials');
    const { getUserById } = require('../lib/db/user-session');
    const { saveGeneration } = require('../lib/db/generation-writes');
    const { failOrCancelGeneration, updateGeneration } = require('../lib/db/generation-mutations');
    const { getGenerationMedia } = require('../lib/db/generation-lookup-reads');
    const { putGenerationReferenceAsset, getGenerationReferenceAsset } = require('../lib/db/generation-reference-assets');
    const { deleteGeneration, deleteGenerations, deleteAllUserGenerations, deleteAllFailedGenerations } =
      require('../lib/db/generation-deletes');
    const { createInviteCode, createRedemptionCodes, getStatsOverview } = require('../lib/db/codes');
    const { applyInviteCode } = require('../lib/db/invite-code-user');
    const { redeemCode } = require('../lib/db/redeem-code-user');
    const db = getAdapter();
    t.after(() => db.close());
    await ensureDatabase();
    const mail = randomUUID() + '@example.test';
    const password = randomUUID();
    const a = await createUser(mail, password, 'Owner', 'user', 30);
    const b = await createUser(randomUUID() + '@example.test', randomUUID(), 'Other', 'user', 0);
    assert.equal((await verifyPassword(mail.toUpperCase(), password)).id, a.id);
    assert.equal(await verifyPassword(mail, 'wrong'), null);
    assert.equal(typeof (await getUserById(a.id)).balance, 'number');
    const submit = () => saveGeneration({ userId:a.id, type:'gemini-image', cost:10, status:'pending',
      balancePrecharged:true, params:{}, prompt:randomUUID(), resultUrl:'' }, true);
    const jobs = await Promise.allSettled(Array.from({ length: 8 }, submit));
    const accepted = jobs.filter(r => r.status === 'fulfilled').map(r => r.value.id);
    assert.equal(accepted.length, 3);
    assert.ok(jobs.filter(r => r.status === 'rejected').every(r => r.reason.message === 'Insufficient balance'));
    assert.equal((await getUserById(a.id)).balance, 0);
    const [failed, completed, pending] = accepted;
    for (const id of accepted) await putGenerationReferenceAsset(id, 0, 'image/png', Buffer.from([0, 1, 255]));
    const refunds = await Promise.all(Array.from({length: 6}, () => failOrCancelGeneration(failed, a.id, 10, 'failed')));
    assert.equal(refunds.filter(Boolean).length, 1);
    assert.equal((await getUserById(a.id)).balance, 10);
    await updateGeneration(completed, {status:'completed',resultUrl:'file:demo.png'}, a.id);
    assert.equal(await deleteGeneration(completed, b.id), false);
    assert.ok(await getGenerationMedia(completed));
    assert.equal(await deleteAllFailedGenerations(a.id), 1);
    assert.equal(await getGenerationReferenceAsset(failed, 0), null);
    assert.equal(await deleteGenerations([completed, pending], a.id), 1);
    assert.equal(await getGenerationMedia(completed), null);
    assert.equal(await getGenerationReferenceAsset(completed, 0), null);
    assert.deepEqual((await getGenerationReferenceAsset(pending, 0)).buffer, Buffer.from([0, 1, 255]));
    assert.equal(await deleteAllUserGenerations(a.id), 0);
    await failOrCancelGeneration(pending, a.id, 10, 'cancelled');
    assert.equal(await deleteGeneration(pending, a.id), true);
    const [code] = await createRedemptionCodes(1, 25);
    const redemption = await Promise.all(Array.from({ length: 8 }, () => redeemCode(code.code.toLowerCase(), b.id)));
    assert.equal(redemption.filter(r => r.success).length, 1);
    const invite = await createInviteCode(a.id, 6, 9);
    const use = await Promise.all(Array.from({ length: 8 }, () => applyInviteCode(invite.code, b.id)));
    assert.equal(use.filter(r => r.success).length, 1);
    assert.equal((await getUserById(a.id)).balance, 29);
    assert.equal((await getUserById(b.id)).balance, 31);
    assert.ok(await getStatsOverview(7));
  });
