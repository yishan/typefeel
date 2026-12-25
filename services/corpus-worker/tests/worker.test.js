import assert from 'node:assert/strict';
import test from 'node:test';
import corpus from '../../../data/passages.json' with { type: 'json' };
import worker from '../src/index.js';
import { validateCorpusBundle } from '../../../packages/practice/src/corpus-validator.js';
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
  const res = validateCorpusBundle(corpus, { checkProgression: true });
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
  const res = validateCorpusBundle(badProgression, { checkProgression: true });
  assert.equal(res.valid, false);
  assert.ok(res.errors.some(e => e.includes('medium_does_not_start_with_short')));
});

test('worker publish rejects entries failing matchesLanguage, context, and canonical qualityIssues checks with 422', async () => {
  const r2 = createMockR2();
  const env = { CORPUS_BUCKET: r2, ADMIN_TOKEN: 'secret-123' };

  const zhShort = corpus.entries.find(e => e.language === 'zh' && e.length === 'short');
  const baseEnText = 'The quiet neighborhood library opens its tall oak doors each morning while sunlight settles across the wooden reading tables. Visitors bring notebooks, borrow thick history volumes, and spend an unhurried hour studying beside the courtyard windows before the midday street traffic grows loud.';

  const cases = [
    {
      name: 'language mismatch (Mandarin text tagged as Cantonese)',
      entry: {
        ...zhShort,
        id: 'yue-mismatch-01',
        family: 'yue-mismatch-01',
        language: 'yue',
      },
      expectedError: 'yue-mismatch-01:language',
    },
    {
      name: 'leading context phrase',
      entry: {
        id: 'en-context-01',
        language: 'en',
        topic: 'notes',
        family: 'en-context-01',
        length: 'short',
        text: `As mentioned above, ${baseEnText[0].toLowerCase()}${baseEnText.slice(1)}`,
      },
      expectedError: 'en-context-01:context',
    },
    {
      name: 'unsupported characters',
      entry: {
        id: 'en-chars-01',
        language: 'en',
        topic: 'notes',
        family: 'en-chars-01',
        length: 'short',
        text: baseEnText.replace('wooden reading tables', 'wooden reading tables #4'),
      },
      expectedError: 'en-chars-01:characters',
    },
    {
      name: 'unbalanced punctuation',
      entry: {
        id: 'en-punct-01',
        language: 'en',
        topic: 'notes',
        family: 'en-punct-01',
        length: 'short',
        text: baseEnText.replace('wooden reading tables', '(wooden reading tables'),
      },
      expectedError: 'en-punct-01:punctuation',
    },
    {
      name: 'incomplete sentence ending',
      entry: {
        id: 'en-incomplete-01',
        language: 'en',
        topic: 'notes',
        family: 'en-incomplete-01',
        length: 'short',
        text: baseEnText.slice(0, -1),
      },
      expectedError: 'en-incomplete-01:incomplete',
    },
  ];

  for (const { name, entry, expectedError } of cases) {
    const res = await worker.fetch(new Request('https://corpus.typefeel.app/v1/admin/publish', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer secret-123',
      },
      body: JSON.stringify({
        feedId: 'regression',
        bundle: { version: 2, entries: [entry] },
      }),
    }), env);

    assert.equal(res.status, 422, `${name} should return 422`);
    const body = await res.json();
    assert.equal(body.error, 'validation_failed', `${name} should report validation_failed`);
    assert.deepEqual(body.errors, [expectedError], `${name} should emit canonical error code`);
  }

  // Rejected publishes must not write bundle or manifest objects to R2
  assert.equal(r2._raw.size, 0);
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
