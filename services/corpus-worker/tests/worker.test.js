import assert from 'node:assert/strict';
import test from 'node:test';
import corpus from '../../../data/passages.json' with { type: 'json' };
import worker from '../src/index.js';
import { validateCorpus } from '../src/lib/validator.js';
import { computeEtag } from '../src/lib/etag.js';

function createMockR2() {
  const store = new Map();
  return {
    async get(key) {
      if (!store.has(key)) return null;
      const item = store.get(key);
      return {
        body: item.value,
        httpEtag: item.etag,
        customMetadata: item.customMetadata,
        async json() { return JSON.parse(item.value); },
        async text() { return item.value; },
      };
    },
    async put(key, value, options = {}) {
      store.set(key, {
        value: typeof value === 'string' ? value : JSON.stringify(value),
        etag: await computeEtag(value),
        customMetadata: options.customMetadata || {},
      });
    },
    _raw: store,
  };
}

test('validator accepts data/passages.json', () => {
  const res = validateCorpus(corpus);
  assert.equal(res.valid, true);
  assert.equal(res.errors.length, 0);
  assert.equal(res.validEntries.length, corpus.entries.length);
});

test('validator catches progression mismatches in families', () => {
  const shortEntry = corpus.entries.find(e => e.id === 'zh-travel-01');
  const mediumEntry = corpus.entries.find(e => e.id === 'zh-travel-01-medium');
  const badProgression = {
    version: 2,
    entries: [
      shortEntry,
      {
        ...mediumEntry,
        text: '今天清晨的阳光洒在站台避雨棚上。' + mediumEntry.text.slice(16),
      },
    ],
  };
  const res = validateCorpus(badProgression);
  assert.equal(res.valid, false);
  assert.ok(res.errors.some(e => e.includes('medium_does_not_start_with_short')));
});

test('worker routes: manifest and corpus delivery with mock R2', async () => {
  const r2 = createMockR2();
  const env = { CORPUS_BUCKET: r2, ADMIN_TOKEN: 'secret-123' };

  // 1. Manifest initially returns default template
  const res1 = await worker.fetch(new Request('https://corpus.typefeel.app/v1/manifest'), env);
  assert.equal(res1.status, 200);
  const manifest1 = await res1.json();
  assert.equal(manifest1.schemaVersion, 1);
  const etag = res1.headers.get('ETag');
  assert.ok(etag);

  // 2. Publish a valid corpus bundle
  const publishReq = new Request('https://corpus.typefeel.app/v1/admin/publish', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Authorization': 'Bearer secret-123',
    },
    body: JSON.stringify({
      feedId: 'default',
      name: 'Default Feed',
      description: 'Official test corpus',
      bundle: corpus,
    }),
  });
  const publishRes = await worker.fetch(publishReq, env);
  assert.equal(publishRes.status, 200);
  const publishData = await publishRes.json();
  assert.equal(publishData.success, true);
  assert.equal(publishData.feedId, 'default');
  assert.equal(publishData.stats.zh.short, 32);

  // 3. Manifest now shows updated feed
  const res2 = await worker.fetch(new Request('https://corpus.typefeel.app/v1/manifest'), env);
  const manifest2 = await res2.json();
  assert.ok(manifest2.feeds.default);
  assert.equal(manifest2.feeds.default.version, 2);

  // 4. Fetch corpus bundle
  const corpusRes = await worker.fetch(new Request('https://corpus.typefeel.app/v1/corpora/default.json'), env);
  assert.equal(corpusRes.status, 200);
  const corpusBundle = await corpusRes.json();
  assert.equal(corpusBundle.entries.length, corpus.entries.length);

  // 5. 304 Not Modified when client provides matching ETag
  const bundleEtag = corpusRes.headers.get('ETag');
  const cachedRes = await worker.fetch(new Request('https://corpus.typefeel.app/v1/corpora/default.json', {
    headers: { 'If-None-Match': bundleEtag },
  }), env);
  assert.equal(cachedRes.status, 304);

  // 6. Unauthorized on publish without token
  const unauthRes = await worker.fetch(new Request('https://corpus.typefeel.app/v1/admin/publish', {
    method: 'POST',
  }), env);
  assert.equal(unauthRes.status, 401);
});
