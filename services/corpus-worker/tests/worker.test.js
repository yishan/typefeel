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

function createConditionalMockR2() {
  const store = new Map();
  const getCalls = [];
  let seq = 0;

  return {
    getCalls,
    async get(key, options) {
      getCalls.push({ key, hasOnlyIf: Boolean(options?.onlyIf), onlyIf: options?.onlyIf || null });
      if (!store.has(key)) return null;
      const item = store.get(key);
      const ifNoneMatch = options?.onlyIf?.get?.('If-None-Match') || null;
      if (ifNoneMatch && ifNoneMatch === item.httpEtag) {
        return {
          httpEtag: item.httpEtag,
          customMetadata: item.customMetadata,
        };
      }
      return {
        body: item.value,
        httpEtag: item.httpEtag,
        customMetadata: item.customMetadata,
        async json() { return JSON.parse(item.value); },
        async text() { return item.value; },
      };
    },
    async put(key, value, options = {}) {
      seq += 1;
      const serialized = typeof value === 'string' ? value : JSON.stringify(value);
      const httpEtag = `"r2-etag-${seq}"`;
      const customMetadata = options.customMetadata || {};
      store.set(key, { value: serialized, httpEtag, customMetadata });
      return { key, httpEtag, customMetadata };
    },
    _raw: store,
  };
}

test('worker routes: conditional R2 onlyIf, CORS ETag header, compact publish, and end-to-end syncCorpus alignment', async () => {
  const { createCorpusStore, syncCorpus } = await import('../../../packages/practice/src/corpus-sync.js');
  const r2 = createConditionalMockR2();
  const env = { CORPUS_BUCKET: r2, ADMIN_TOKEN: 'secret-123' };

  const publish = async (feedId, name, bundle) => {
    const req = new Request('https://corpus.typefeel.app/v1/admin/publish', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': 'Bearer secret-123',
      },
      body: JSON.stringify({ feedId, name, bundle }),
    });
    return worker.fetch(req, env);
  };

  // 1. Publish default feed and verify compact JSON, revision/updatedAt, and ETag alignment
  const pubRes = await publish('default', 'Default Feed', structuredClone(corpus));
  assert.equal(pubRes.status, 200);
  const pubData = await pubRes.json();

  const storedBundleRaw = r2._raw.get('feeds/default.json').value;
  assert.ok(!storedBundleRaw.includes('\n  '), 'Published bundle should be compact JSON');
  assert.ok(Buffer.byteLength(storedBundleRaw, 'utf8') < 215000, `Expected compact bundle <215KB, got ${Buffer.byteLength(storedBundleRaw, 'utf8')}`);
  const storedBundle = JSON.parse(storedBundleRaw);
  assert.equal(storedBundle.revision, pubData.revision);
  assert.equal(storedBundle.revision, corpus.revision || 1);
  assert.equal(typeof storedBundle.updatedAt, 'string');
  assert.ok(storedBundle.updatedAt.length > 0);

  const storedManifestRaw = r2._raw.get('manifest.json').value;
  assert.ok(!storedManifestRaw.includes('\n  '), 'Published manifest should be compact JSON');
  const storedManifest = JSON.parse(storedManifestRaw);

  // Verify CORS Access-Control-Expose-Headers: ETag and ETag equality
  const manifestRes = await worker.fetch(new Request('https://corpus.typefeel.app/v1/manifest'), env);
  assert.equal(manifestRes.headers.get('Access-Control-Expose-Headers'), 'ETag');
  const corpusRes = await worker.fetch(new Request('https://corpus.typefeel.app/v1/corpora/default.json'), env);
  assert.equal(corpusRes.headers.get('Access-Control-Expose-Headers'), 'ETag');

  const corpusHeaderEtag = corpusRes.headers.get('ETag');
  assert.equal(pubData.etag, corpusHeaderEtag);
  assert.equal(storedManifest.feeds.default.etag, corpusHeaderEtag);

  // Verify conditional R2 onlyIf on both /v1/manifest and /v1/corpora/default.json
  r2.getCalls.length = 0;
  const manifest304 = await worker.fetch(new Request('https://corpus.typefeel.app/v1/manifest', {
    headers: { 'If-None-Match': manifestRes.headers.get('ETag') },
  }), env);
  assert.equal(manifest304.status, 304);
  assert.equal(r2.getCalls[0].key, 'manifest.json');
  assert.equal(r2.getCalls[0].hasOnlyIf, true);

  const corpus304 = await worker.fetch(new Request('https://corpus.typefeel.app/v1/corpora/default.json', {
    headers: { 'If-None-Match': corpusHeaderEtag },
  }), env);
  assert.equal(corpus304.status, 304);
  assert.equal(r2.getCalls[1].key, 'feeds/default.json');
  assert.equal(r2.getCalls[1].hasOnlyIf, true);

  // 2. End-to-end syncCorpus against worker
  const storageMap = new Map();
  const storage = {
    getItem: k => (storageMap.has(k) ? storageMap.get(k) : null),
    setItem: (k, v) => storageMap.set(k, String(v)),
    removeItem: k => storageMap.delete(k),
  };
  const store = createCorpusStore({ storage });

  let bundleRequests = 0;
  const workerFetch = async (url, opts) => {
    if (url.includes('/corpora/')) bundleRequests += 1;
    return worker.fetch(new Request(url, { headers: opts?.headers }), env);
  };

  const sync1 = await syncCorpus({ endpoint: 'https://corpus.typefeel.app/v1', store, fetch: workerFetch });
  assert.equal(sync1.success, true);
  assert.equal(sync1.updated, true);
  assert.equal(bundleRequests, 1);

  const sync2 = await syncCorpus({ endpoint: 'https://corpus.typefeel.app/v1', store, fetch: workerFetch });
  assert.equal(sync2.success, true);
  assert.equal(sync2.updated, false);
  assert.equal(sync2.reason, 'not_modified');
  assert.equal(bundleRequests, 1);

  // 3. Publish a second feed (curated) -> manifest ETag changes, default stays unchanged
  const curatedRes = await publish('curated', 'Curated Feed', structuredClone(corpus));
  assert.equal(curatedRes.status, 200);

  const sync3 = await syncCorpus({ endpoint: 'https://corpus.typefeel.app/v1', store, fetch: workerFetch });
  assert.equal(sync3.success, true);
  assert.equal(sync3.updated, false);
  assert.equal(sync3.reason, 'up_to_date');
  assert.equal(bundleRequests, 1);

  // 4. Following sync sends updated manifestEtag and receives 304
  const sync4 = await syncCorpus({ endpoint: 'https://corpus.typefeel.app/v1', store, fetch: workerFetch });
  assert.equal(sync4.success, true);
  assert.equal(sync4.updated, false);
  assert.equal(sync4.reason, 'not_modified');
  assert.equal(bundleRequests, 1);
});

test('worker CORS: read-only wildcard on public routes and omitted on admin routes', async () => {
  const r2 = createMockR2();
  const env = { CORPUS_BUCKET: r2, ADMIN_TOKEN: 'secret-123' };

  // Public preflight returns read-only CORS headers without POST or Authorization
  const publicPreflight = await worker.fetch(new Request('https://corpus.typefeel.app/v1/manifest', {
    method: 'OPTIONS',
    headers: { Origin: 'https://typefeel.app' },
  }), env);
  assert.equal(publicPreflight.status, 204);
  assert.equal(publicPreflight.headers.get('Access-Control-Allow-Origin'), '*');
  assert.equal(publicPreflight.headers.get('Access-Control-Allow-Methods'), 'GET, HEAD, OPTIONS');
  assert.equal(publicPreflight.headers.get('Access-Control-Allow-Headers'), 'If-None-Match');

  // Public GET includes read-only CORS headers
  const healthRes = await worker.fetch(new Request('https://corpus.typefeel.app/health'), env);
  assert.equal(healthRes.status, 200);
  assert.equal(healthRes.headers.get('Access-Control-Allow-Origin'), '*');
  assert.equal(healthRes.headers.get('Access-Control-Allow-Methods'), 'GET, HEAD, OPTIONS');

  // Admin preflight must not expose wildcard CORS or allow POST/Authorization
  const adminPreflight = await worker.fetch(new Request('https://corpus.typefeel.app/v1/admin/publish', {
    method: 'OPTIONS',
    headers: {
      Origin: 'https://untrusted.example',
      'Access-Control-Request-Method': 'POST',
      'Access-Control-Request-Headers': 'Authorization, Content-Type',
    },
  }), env);
  assert.equal(adminPreflight.status, 405);
  assert.equal(adminPreflight.headers.get('Access-Control-Allow-Origin'), null);
  assert.equal(adminPreflight.headers.get('Access-Control-Allow-Methods'), null);
  assert.equal(adminPreflight.headers.get('Access-Control-Allow-Headers'), null);

  // Admin POST responses must not include wildcard CORS headers
  const adminUnauth = await worker.fetch(new Request('https://corpus.typefeel.app/v1/admin/publish', {
    method: 'POST',
  }), env);
  assert.equal(adminUnauth.status, 401);
  assert.equal(adminUnauth.headers.get('Access-Control-Allow-Origin'), null);
});

test('worker admin auth: requires strict Bearer scheme and fails closed', async () => {
  const r2 = createMockR2();
  const env = { CORPUS_BUCKET: r2, ADMIN_TOKEN: 'secret-123' };

  // Raw token without Bearer prefix must be rejected with 401 (before JSON body parsing)
  const rawTokenRes = await worker.fetch(new Request('https://corpus.typefeel.app/v1/admin/publish', {
    method: 'POST',
    headers: {
      Authorization: 'secret-123',
      'Content-Type': 'application/json',
    },
    body: '{invalid-json',
  }), env);
  assert.equal(rawTokenRes.status, 401);

  // Non-Bearer scheme must be rejected with 401
  const basicSchemeRes = await worker.fetch(new Request('https://corpus.typefeel.app/v1/admin/publish', {
    method: 'POST',
    headers: { Authorization: 'Basic secret-123' },
  }), env);
  assert.equal(basicSchemeRes.status, 401);

  // Extra whitespace-separated tokens must be rejected with 401
  const extraSegmentRes = await worker.fetch(new Request('https://corpus.typefeel.app/v1/admin/publish', {
    method: 'POST',
    headers: { Authorization: 'Bearer secret-123 extra' },
  }), env);
  assert.equal(extraSegmentRes.status, 401);

  // Wrong token must be rejected with 401
  const wrongTokenRes = await worker.fetch(new Request('https://corpus.typefeel.app/v1/admin/publish', {
    method: 'POST',
    headers: { Authorization: 'Bearer wrong-token' },
  }), env);
  assert.equal(wrongTokenRes.status, 401);

  // Empty or unset ADMIN_TOKEN must fail closed with 401
  const emptyEnvRes = await worker.fetch(new Request('https://corpus.typefeel.app/v1/admin/publish', {
    method: 'POST',
    headers: { Authorization: 'Bearer secret-123' },
  }), { CORPUS_BUCKET: r2, ADMIN_TOKEN: '' });
  assert.equal(emptyEnvRes.status, 401);

  // Case-insensitive Bearer scheme with valid token passes auth (reaches body validation)
  const validLowerBearerRes = await worker.fetch(new Request('https://corpus.typefeel.app/v1/admin/publish', {
    method: 'POST',
    headers: {
      Authorization: 'bearer secret-123',
      'Content-Type': 'application/json',
    },
    body: '{invalid-json',
  }), env);
  assert.equal(validLowerBearerRes.status, 400);
});

test('worker 500 responses sanitize internal errors and scope CORS by route', async () => {
  const failingEnv = {
    ADMIN_TOKEN: 'secret-123',
    CORPUS_BUCKET: {
      async get() {
        throw new Error('INTERNAL_R2_CANARY_ERROR_DETAIL');
      },
      async put() {
        throw new Error('INTERNAL_R2_CANARY_PUT_DETAIL');
      },
    },
  };

  // Public route 500 omits err.message and keeps read-only public CORS
  const publicErrRes = await worker.fetch(
    new Request('https://corpus.typefeel.app/v1/manifest'),
    failingEnv,
  );
  assert.equal(publicErrRes.status, 500);
  const publicErrText = await publicErrRes.text();
  assert.equal(publicErrText.includes('INTERNAL_R2_CANARY_ERROR_DETAIL'), false);
  assert.deepEqual(JSON.parse(publicErrText), { error: 'internal_error' });
  assert.equal(publicErrRes.headers.get('Access-Control-Allow-Origin'), '*');
  assert.equal(publicErrRes.headers.get('Access-Control-Allow-Methods'), 'GET, HEAD, OPTIONS');

  // Admin route 500 omits err.message and does not attach CORS headers
  const adminErrRes = await worker.fetch(new Request('https://corpus.typefeel.app/v1/admin/publish', {
    method: 'POST',
    headers: {
      Authorization: 'Bearer secret-123',
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      feedId: 'default',
      bundle: corpus,
    }),
  }), failingEnv);
  assert.equal(adminErrRes.status, 500);
  const adminErrText = await adminErrRes.text();
  assert.equal(adminErrText.includes('INTERNAL_R2_CANARY_ERROR_DETAIL'), false);
  assert.deepEqual(JSON.parse(adminErrText), { error: 'internal_error' });
  assert.equal(adminErrRes.headers.get('Access-Control-Allow-Origin'), null);
});
