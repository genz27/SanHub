// node --test scripts/verify-bucket-preview.cjs
require('./load-typescript.cjs');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { NextRequest } = require('next/server');
const { randomUUID } = require('node:crypto');
const { invalidateGenerationLookups } = require('../lib/db/generation-cache');
const { FrameCache, invalidateBucketMedia } = require('../lib/bucket-cache');
const { mapGenerationListRow, generationListColumns } = require('../lib/db/generation-row');
const s3 = require('../lib/s3-cache');
const preview = require('../lib/media-preview');
const { streamProtectedMedia } = require('../lib/protected-media');

const prefix = '/cache/s3?bucket=abc&key=prefix/';
const jpeg = Buffer.from([255, 216, 255, 224, 1, 2, 255, 217]);
const bucket = { id: 'abc', bucketName: 'private' };
const url = 'https://studio.invalid/api/media/';
function request(id, query = '', headers = {}, method = 'GET') {
  return new NextRequest(url + id + query, { method, headers });
}

test('the feed emits authenticated poster URLs without returning the S3 key', () => {
  assert.match(generationListColumns(true, true), /LEFT\(result_url, 10\) = '\/cache\/s3\?' THEN 'bucket'/);
  for (const type of ['sora-video', 'gemini-image']) {
    const item = mapGenerationListRow({ id:'example', result_url:'bucket', type });
    assert.equal(item.params.previewUrl, '/api/media/example?preview=1');
    assert.equal(item.resultUrl, '/api/media/example');
    assert.doesNotMatch(JSON.stringify(item),/\/cache\/s3/);
  }
});

test('memory is byte bounded with LRU promotion, TTL and separate scopes', () => {
  const cache = new FrameCache(6,60000);
  const item = {scope:'x', bytes:Buffer.alloc(3)};
  cache.put('a',item);
  cache.put('b',item);
  assert.equal(cache.get('a','x'),item);
  cache.put('c',item);
  assert.equal(cache.get('b','x'),undefined);
  assert.equal(cache.get('a','x'),item);
  assert.equal(cache.get('a','y'),undefined);
  const expired = new FrameCache(6,0);
  expired.put('a',item);
  assert.equal(expired.get('a','x'),undefined);
  cache.put('d',{ ...item, bytes:Buffer.alloc(7) });
  assert.equal(cache.get('d','x'),undefined);
});

test('authorization precedes cache, coalesced previews, revalidation and explicit downloads', async t => {
  const id = randomUUID();
  const original = Buffer.from('unmodified image');
  let user = {id:'owner', role:'user'};
  let active = true, reads = 0;
  let resultUrl = prefix + id + '.png';
  t.mock.method(require('next-auth/next'), 'getServerSession', async () => user ? {user} : null);
  t.mock.method(require('../lib/db/user-session'), 'getUserById', async () => user);
  t.mock.method(require('../lib/db/generation-lookup-reads'), 'getGenerationMedia', async () => ({
    id, userId: 'owner', type:'gemini-image', resultUrl,
  }));
  t.mock.method(s3,'resolveObjectBucket',async () => {
    if (!active) throw new Error('Disabled bucket');
    return bucket;
  });
  t.mock.method(s3,'fetchBucketObject',async (_pointer,req) => {
    assert.equal(req.headers.has('cookie'),false);
    reads++;
    return new Response(original,{headers:{'Content-Type':'image/png',ETag:'"original"'}});
  });
  t.mock.method(preview,'extractFrame',async bytes => {
    assert.deepEqual(original,bytes);
    return jpeg;
  });
  const get = (query = '?preview=1', headers, method) =>
    require('../app/api/media/[id]/route').GET(request(id,query,headers,method),{params:Promise.resolve({id})});
  const [first,joined] = await Promise.all([get(),get()]);
  assert.equal(first.headers.get('x-sanhub-preview'),'MISS');
  assert.equal(joined.headers.get('x-sanhub-preview'),'COALESCED');
  assert.equal(first.headers.get('content-type'),'image/jpeg');
  assert.equal(first.headers.get('vary'),'Cookie');
  assert.match(first.headers.get('cache-control'),/private/);
  assert.deepEqual(Buffer.from(await first.arrayBuffer()),jpeg);
  const etag = first.headers.get('etag');
  assert.ok(etag && etag !== '"original"');
  const matched = await get('?preview=1',{'If-None-Match':etag});
  assert.equal(matched.status,304);
  assert.equal(matched.headers.get('x-sanhub-preview'),'HIT');
  const head = await get('?preview=1',{},'HEAD');
  assert.equal(head.body,null);
  assert.equal(head.headers.get('content-length'),String(jpeg.length));
  assert.equal(await (await get('')).text(),original.toString());
  assert.equal(reads,1);
  user = null;
  assert.equal((await get('?preview=1',{'If-None-Match':etag})).status,401);
  user = {id:'other',role:'user'};
  assert.equal((await get()).status,403);
  user = {id:'owner',role:'user',disabled:true};
  assert.equal((await get()).status,401);
  user.disabled=false;
  active=false;
  assert.equal((await get()).status,502);
  active=true;
  assert.equal(reads,1);
  const download=await get('?preview=1&download=1');
  assert.match(download.headers.get('content-disposition'),/attachment/);
  assert.equal(await download.text(),original.toString());
  assert.equal(reads,2);
  invalidateGenerationLookups([id]);
  assert.equal((await get()).headers.get('x-sanhub-preview'),'MISS');
  assert.equal(reads,3);
  resultUrl = 'data:image/png;base64,' + original.toString('base64');
  t.mock.method(preview, 'localPreview', async data => {
    assert.deepEqual(data, original);
    return new Response(jpeg, { headers: { 'Content-Type':'image/jpeg', 'Cache-Control':'private, no-store' } });
  });
  assert.equal((await get()).headers.get('content-type'), 'image/jpeg');
  assert.equal(await (await get('?download=1')).text(), original.toString());
  assert.equal(reads,3);
});

test('a video poster reads only the prefix, cached ranges stay exact and larger reads pass through', async t => {
  const id=randomUUID();
  const object=prefix + id + '.mp4';
  const get=(query,headers)=>streamProtectedMedia(request(id,query,headers),object,id,true);
  const ranges=[];
  t.mock.method(s3,'resolveObjectBucket',async () => bucket);
  t.mock.method(s3,'fetchBucketObject',async (_pointer,req) => {
    const range=req.headers.get('range');
    ranges.push(range);
    if (range==='bytes=0-1048575') {
      assert.equal(req.headers.has('if-none-match'),false);
      return new Response('abcdef',{status:206, headers:{ETag:'"video"','Content-Range':'bytes 0-5/10','Content-Type':'video/mp4'}});
    }
    return new Response('abcdefghij',{headers:{ETag:'"video"','Content-Type':'video/mp4'}});
  });
  t.mock.method(preview,'extractFrame',async () => jpeg);
  assert.equal((await get('?preview=1',{'If-None-Match':'"video"'})).status,200);
  const short=await get('',{Range:'bytes=1-3','If-Range':'"video"'});
  assert.equal(short.status,206);
  assert.equal(short.headers.get('x-sanhub-media'),'HIT');
  assert.equal(short.headers.get('content-range'),'bytes 1-3/10');
  assert.equal(short.headers.get('accept-ranges'),'bytes');
  assert.equal(await short.text(),'bcd');
  assert.equal((await get('',{Range:'bytes=11-12'})).status,416);
  assert.deepEqual(ranges,['bytes=0-1048575']);
  assert.equal(await (await get('')).text(),'abcdefghij');
  assert.equal(await (await get('',{Range:'bytes=1-3','If-Range':'"old"'})).text(),'abcdefghij');
  assert.equal(await (await get('',{Range:'bytes=0-'})).text(),'abcdefghij');
  assert.deepEqual(ranges,['bytes=0-1048575',null,'bytes=1-3','bytes=0-']);
});

test('invalidation while decoding prevents late cache writes', async t => {
  const id=randomUUID();
  const get=()=>streamProtectedMedia(request(id,'?preview=1'),prefix+id+'.jpg',id,false);
  t.mock.method(s3,'resolveObjectBucket',async () => bucket);
  const fetch=t.mock.method(s3,'fetchBucketObject',async () => new Response('source',{headers:{'Content-Type':'image/jpeg'}}));
  t.mock.method(preview,'extractFrame',async () => {
    invalidateBucketMedia(id);
    return jpeg;
  });
  assert.equal((await get()).headers.get('x-sanhub-preview'),'MISS');
  assert.equal((await get()).headers.get('x-sanhub-preview'),'MISS');
  assert.equal(fetch.mock.callCount(),2);
});

test('decode a real JPEG and MP4 through the bounded pipe and local no-store path',
  {skip:!process.env.CLIP_FIXTURE}, async () => {
    const clip=process.env.CLIP_FIXTURE;
    for (const bytes of [fs.readFileSync(path.join(path.dirname(clip),'0.jpg')),fs.readFileSync(clip).subarray(0,1048576)]) {
      const thumbnail=await preview.extractFrame(bytes);
      assert.equal(thumbnail.subarray(0,3).toString('hex'),'ffd8ff');
      assert.ok(thumbnail.length<bytes.length);
    }
    const seek=await preview.extractFrame(fs.readFileSync(clip),true);
    const local=await preview.localPreview(clip,'unit');
    assert.equal(local.headers.get('cache-control'),'private, no-store');
    assert.deepEqual(Buffer.from(await local.arrayBuffer()),seek);
  });
