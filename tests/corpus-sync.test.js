import assert from 'node:assert/strict';
import test from 'node:test';
import corpus from '../data/passages.json' with { type: 'json' };
import { validateCorpusBundle, createCorpusStore, syncCorpus } from '../packages/practice/src/corpus-sync.js';
import { selectPassage, selectPractice } from '../packages/practice/src/practice-text.js';

function createMockStorage(initial = {}) {
  const store = new Map(Object.entries(initial));
  return {
    getItem(key) { return store.has(key) ? store.get(key) : null; },
    setItem(key, val) { store.set(key, String(val)); },
    removeItem(key) { store.delete(key); },
    _raw: store,
  };
}

test('validateCorpusBundle accepts canonical bundle from data/passages.json', () => {
  const res = validateCorpusBundle(corpus);
  assert.equal(res.valid, true);
  assert.equal(res.errors.length, 0);
  assert.equal(res.validEntries.length, corpus.entries.length);
});

test('validateCorpusBundle rejects malformed bundles or bad metadata', () => {
  assert.equal(validateCorpusBundle(null).valid, false);
  assert.equal(validateCorpusBundle({ version: 1, entries: [] }).valid, false);
  assert.equal(validateCorpusBundle({ version: 2, entries: 'not-an-array' }).valid, false);

  const badEntry = {
    version: 2,
    entries: [
      { id: 'en-test-01', language: 'en', topic: 'test', family: 'en-test-01', length: 'short', text: 'Too short.' }
    ]
  };
  const res = validateCorpusBundle(badEntry);
  assert.equal(res.valid, false);
  assert.match(res.errors[0], /length_out_of_bounds/);
});

test('validateCorpusBundle rejects non-canonical typography and unsupported characters', () => {
  const badTypography = {
    version: 2,
    entries: [
      {
        id: 'zh-bad-01',
        language: 'zh',
        topic: 'work',
        family: 'zh-bad-01',
        length: 'short',
        // Uses ASCII quotes instead of Chinese quotes
        text: '清晨的办公室很安静，桌上的文件摆放整齐。"新的一天开始了"，同事打招呼道。大家倒好温水后便各自开始处理邮件与待办事项。'
      }
    ]
  };
  const res = validateCorpusBundle(badTypography);
  assert.equal(res.valid, false);
  assert.match(res.errors[0], /noncanonical_typography/);
});

test('createCorpusStore falls back to bundled corpus when storage is empty or fails', () => {
  const emptyStore = createCorpusStore({ storage: createMockStorage() });
  assert.equal(emptyStore.getEntries().length, corpus.entries.length);
  assert.equal(emptyStore.getMetadata().isDynamic, false);

  // Storage that throws on access
  const faultyStorage = {
    getItem() { throw new Error('QuotaExceeded'); },
    setItem() { throw new Error('QuotaExceeded'); },
    removeItem() { throw new Error('QuotaExceeded'); },
  };
  const safeStore = createCorpusStore({ storage: faultyStorage });
  assert.equal(safeStore.getEntries().length, corpus.entries.length);
  assert.equal(safeStore.save(corpus), false);
});

test('createCorpusStore saves, reads, updates, and clears dynamic entries', () => {
  const storage = createMockStorage();
  const store = createCorpusStore({ storage });

  const dynamicBundle = {
    version: 2,
    feedId: 'curated',
    revision: 3,
    updatedAt: '2026-11-12T12:00:00Z',
    entries: [
      {
        id: 'zh-custom-01',
        language: 'zh',
        topic: 'life',
        family: 'zh-custom-01',
        length: 'short',
        text: '清晨的街道十分宁静，微风吹拂着街角的梧桐树叶。几家早餐铺子已经升起了白色的蒸汽，散发出豆浆与油条的热闹香气。我们迎着初升的晨光慢慢向前走，感受着这座城市在细微处逐渐苏醒过来的平和生机。'
      }
    ]
  };

  const saved = store.save(dynamicBundle, { etag: 'w/12345', feedId: 'curated' });
  assert.equal(saved, true);

  const meta = store.getMetadata();
  assert.equal(meta.isDynamic, true);
  assert.equal(meta.revision, 3);
  assert.equal(meta.etag, 'w/12345');
  assert.equal(meta.count, 1);
  assert.equal(store.getEntries()[0].id, 'zh-custom-01');

  // selectPassage with dynamic pool
  const selected = selectPassage('zh', { length: 'short', pool: store.getEntries() });
  assert.equal(selected.passageId, 'zh-custom-01');

  store.clear();
  assert.equal(store.getMetadata().isDynamic, false);
  assert.equal(store.getEntries().length, corpus.entries.length);
});

test('syncCorpus handles 304 Not Modified, up_to_date, network errors, and successful updates', async () => {
  const storage = createMockStorage();
  const store = createCorpusStore({ storage });

  const customPassage = {
    id: 'zh-remote-01',
    language: 'zh',
    topic: 'nature',
    family: 'zh-remote-01',
    length: 'short',
    text: '山间的晨雾刚刚散开，青翠的树林在阳光下显得格外清新。我们在山道旁的石凳上稍作休息，听着林间清脆的鸟鸣声。山溪从不远处的岩石间流过，发出悦耳的声响，让人暂时忘却了平日里的忙碌与疲惫。'
  };

  const sampleManifest = {
    schemaVersion: 1,
    feeds: {
      default: {
        version: 2,
        revision: 2,
        etag: 'w/etag-rev-2',
        url: 'https://corpus.typefeel.net/v1/corpora/default.json',
      }
    }
  };

  const sampleBundle = {
    version: 2,
    feedId: 'default',
    revision: 2,
    entries: [customPassage]
  };

  // 1. Initial sync (200 OK for manifest and bundle)
  const mockFetch = async (url, opts) => {
    if (url.endsWith('/manifest')) {
      if (opts?.headers?.['If-None-Match'] === '"manifest-rev-2"') {
        return { status: 304, ok: false, headers: new Map([['ETag', '"manifest-rev-2"']]) };
      }
      return {
        status: 200,
        ok: true,
        headers: new Map([['ETag', '"manifest-rev-2"']]),
        json: async () => sampleManifest,
      };
    }
    if (url.endsWith('/corpora/default.json')) {
      return {
        status: 200,
        ok: true,
        headers: new Map([['ETag', 'w/etag-rev-2']]),
        json: async () => sampleBundle,
      };
    }
    return { status: 404, ok: false };
  };

  const sync1 = await syncCorpus({ endpoint: 'https://corpus.typefeel.net/v1', store, fetch: mockFetch });
  assert.equal(sync1.success, true);
  assert.equal(sync1.updated, true);
  assert.equal(sync1.revision, 2);
  assert.equal(store.getEntries()[0].id, 'zh-remote-01');

  // 2. Second sync sends If-None-Match header and receives 304
  const sync2 = await syncCorpus({ endpoint: 'https://corpus.typefeel.net/v1', store, fetch: mockFetch });
  assert.equal(sync2.success, true);
  assert.equal(sync2.updated, false);
  assert.equal(sync2.reason, 'not_modified');

  // 3. Network error does not crash and leaves existing cache intact
  const failingFetch = async () => { throw new Error('Failed to fetch'); };
  const sync3 = await syncCorpus({ endpoint: 'https://corpus.typefeel.net/v1', store, fetch: failingFetch });
  assert.equal(sync3.success, false);
  assert.equal(sync3.reason, 'network_error');
  assert.equal(store.getEntries()[0].id, 'zh-remote-01');

  // 4. Invalid bundle validation failure rejects corrupt payload
  const badBundleFetch = async (url) => {
    if (url.endsWith('/manifest')) {
      return {
        status: 200,
        ok: true,
        json: async () => ({
          feeds: { default: { version: 2, revision: 99, etag: 'w/bad' } }
        })
      };
    }
    return {
      status: 200,
      ok: true,
      json: async () => ({ version: 2, entries: [{ id: 'bad', text: 'invalid' }] })
    };
  };
  const sync4 = await syncCorpus({ endpoint: 'https://corpus.typefeel.net/v1', store, fetch: badBundleFetch });
  assert.equal(sync4.success, false);
  assert.equal(sync4.reason, 'validation_failed');
  // Cache remains safely on revision 2
  assert.equal(store.getMetadata().revision, 2);
});

test('createCorpusStore and syncCorpus support offline toggle, manifest feed discovery, and feed switching', async () => {
  const storage = createMockStorage();
  const store = createCorpusStore({ storage });

  const defaultPassage = {
    id: 'zh-feed-default-01',
    language: 'zh',
    topic: 'life',
    family: 'zh-feed-default-01',
    length: 'short',
    text: '傍晚的河堤上吹过阵阵凉风，远处的桥灯一盏接一盏地亮了起来。散步的人三三两两沿着石板路往前走，水面上映着橙红色的晚霞与岸边树影。我们坐在长椅上聊着今天的工作，直到夜色完全降临才慢慢起身回家。',
  };

  const curatedPassage = {
    id: 'zh-feed-curated-01',
    language: 'zh',
    topic: 'reading',
    family: 'zh-feed-curated-01',
    length: 'short',
    text: '周六上午的旧书店格外安静，木架上摆满了按年代整理好的文学杂志和散文集。老板正在柜台后面给新到的书籍包上牛皮纸封面，阳光穿过百叶窗洒在翻开的书页上。我挑了一本关于城市建筑的随笔集，坐在窗边仔细翻阅目录。',
  };

  let fetchCalls = 0;
  const mockFetch = async (url, opts) => {
    fetchCalls++;
    if (url.endsWith('/manifest')) {
      return {
        status: 200,
        ok: true,
        json: async () => ({
          schemaVersion: 1,
          feeds: {
            default: { name: 'Type Feel Default', description: 'Default feed', version: 2, revision: 1, etag: 'w/def-1' },
            curated: { name: 'Curated Essays', description: 'Literature essays', version: 2, revision: 4, etag: 'w/cur-4' },
          },
        }),
      };
    }
    if (url.endsWith('/corpora/default.json')) {
      return {
        status: 200,
        ok: true,
        headers: new Map([['ETag', 'w/def-1']]),
        json: async () => ({ version: 2, revision: 1, entries: [defaultPassage] }),
      };
    }
    if (url.endsWith('/corpora/curated.json')) {
      return {
        status: 200,
        ok: true,
        headers: new Map([['ETag', 'w/cur-4']]),
        json: async () => ({ version: 2, revision: 4, entries: [curatedPassage] }),
      };
    }
    return { status: 404, ok: false };
  };

  // 1. Initial sync discovers available feeds and caches default
  const res1 = await syncCorpus({ endpoint: 'https://corpus.typefeel.net/v1', store, fetch: mockFetch });
  assert.equal(res1.updated, true);
  assert.equal(store.getEntries().length, 1);
  assert.equal(store.getEntries()[0].id, 'zh-feed-default-01');
  assert.deepEqual(store.getMetadata().availableFeeds.map(f => f.id), ['default', 'curated']);

  // 2. Switch to offline built-in mode
  store.setFeed('offline');
  assert.equal(store.getMetadata().mode, 'offline');
  assert.equal(store.getMetadata().feedId, 'offline');
  assert.equal(store.getMetadata().isDynamic, false);
  assert.equal(store.getEntries().length, corpus.entries.length);

  // 3. Background sync skips network requests in offline mode unless forced
  const beforeOfflineCalls = fetchCalls;
  const offlineSync = await syncCorpus({ endpoint: 'https://corpus.typefeel.net/v1', store, fetch: mockFetch });
  assert.equal(offlineSync.reason, 'offline_mode');
  assert.equal(fetchCalls, beforeOfflineCalls);

  // 4. Switching back to default restores previously cached default feed without redownload
  store.setFeed('default');
  assert.equal(store.getMetadata().mode, 'cloud');
  assert.equal(store.getMetadata().isDynamic, true);
  assert.equal(store.getEntries()[0].id, 'zh-feed-default-01');

  // 5. Switching to curated resets dynamic entries temporarily, then syncs curated bundle
  store.setFeed('curated');
  assert.equal(store.getMetadata().feedId, 'curated');
  assert.equal(store.getMetadata().isDynamic, false);
  assert.equal(store.getEntries().length, corpus.entries.length);

  const res2 = await syncCorpus({ endpoint: 'https://corpus.typefeel.net/v1', store, fetch: mockFetch });
  assert.equal(res2.updated, true);
  assert.equal(res2.feedId, 'curated');
  assert.equal(store.getMetadata().feedId, 'curated');
  assert.equal(store.getMetadata().revision, 4);
  assert.equal(store.getEntries().length, 1);
  assert.equal(store.getEntries()[0].id, 'zh-feed-curated-01');
});

test('syncCorpus tracks separate manifestEtag and bundle etag across 304, multi-feed up_to_date, bundle 304, and legacy upgrades', async () => {
  const storage = createMockStorage();
  const store = createCorpusStore({ storage });

  const passage = {
    id: 'zh-etag-01',
    language: 'zh',
    topic: 'life',
    family: 'zh-etag-01',
    length: 'short',
    text: '清晨的街道十分宁静，微风吹拂着街角的梧桐树叶。几家早餐铺子已经升起了白色的蒸汽，散发出豆浆与油条的热闹香气。我们迎着初升的晨光慢慢向前走，感受着这座城市在细微处逐渐苏醒过来的平和生机。',
  };

  let manifestEtag = '"manifest-v1"';
  let feedRevision = 1;
  let feedEtag = '"bundle-default-v1"';
  let manifestFeeds = {
    default: { version: 2, revision: feedRevision, etag: feedEtag },
  };
  let bundleFetchCount = 0;
  let lastManifestIfNoneMatch = null;
  let lastBundleIfNoneMatch = null;
  let forceBundle304 = false;

  const mockFetch = async (url, opts) => {
    if (url.endsWith('/manifest')) {
      lastManifestIfNoneMatch = opts?.headers?.['If-None-Match'] ?? null;
      if (lastManifestIfNoneMatch === manifestEtag) {
        return { status: 304, ok: false, headers: new Map([['ETag', manifestEtag]]) };
      }
      return {
        status: 200,
        ok: true,
        headers: new Map([['ETag', manifestEtag]]),
        json: async () => ({ schemaVersion: 1, feeds: manifestFeeds }),
      };
    }
    if (url.endsWith('/corpora/default.json')) {
      bundleFetchCount++;
      lastBundleIfNoneMatch = opts?.headers?.['If-None-Match'] ?? null;
      if (forceBundle304 && lastBundleIfNoneMatch === '"bundle-default-v1"') {
        return { status: 304, ok: false, headers: new Map([['ETag', '"bundle-default-v1"']]) };
      }
      return {
        status: 200,
        ok: true,
        headers: new Map([['ETag', feedEtag]]),
        json: async () => ({ version: 2, feedId: 'default', revision: feedRevision, entries: [passage] }),
      };
    }
    return { status: 404, ok: false };
  };

  // 1. Initial sync persists both manifestEtag and bundle etag separately
  const sync1 = await syncCorpus({ endpoint: 'https://corpus.typefeel.net/v1', store, fetch: mockFetch });
  assert.equal(sync1.success, true);
  assert.equal(sync1.updated, true);
  assert.equal(lastManifestIfNoneMatch, null);
  assert.equal(store.getMetadata().manifestEtag, '"manifest-v1"');
  assert.equal(store.getMetadata().etag, '"bundle-default-v1"');
  assert.equal(bundleFetchCount, 1);

  // 2. Unchanged sync sends manifestEtag, receives 304, skips bundle fetch
  const sync2 = await syncCorpus({ endpoint: 'https://corpus.typefeel.net/v1', store, fetch: mockFetch });
  assert.equal(sync2.success, true);
  assert.equal(sync2.updated, false);
  assert.equal(sync2.reason, 'not_modified');
  assert.equal(lastManifestIfNoneMatch, '"manifest-v1"');
  assert.equal(bundleFetchCount, 1);

  // 3. Another feed updates the manifest while default stays unchanged -> up_to_date, new manifestEtag saved, 0 bundle requests
  manifestEtag = '"manifest-v2"';
  manifestFeeds = {
    default: { version: 2, revision: 1, etag: '"bundle-default-v1"' },
    curated: { version: 2, revision: 1, etag: '"bundle-curated-v1"' },
  };
  const sync3 = await syncCorpus({ endpoint: 'https://corpus.typefeel.net/v1', store, fetch: mockFetch });
  assert.equal(sync3.success, true);
  assert.equal(sync3.updated, false);
  assert.equal(sync3.reason, 'up_to_date');
  assert.equal(store.getMetadata().manifestEtag, '"manifest-v2"');
  assert.equal(store.getMetadata().etag, '"bundle-default-v1"');
  assert.equal(bundleFetchCount, 1);

  // 4. Subsequent sync uses the newly persisted manifestEtag and gets 304
  const sync4 = await syncCorpus({ endpoint: 'https://corpus.typefeel.net/v1', store, fetch: mockFetch });
  assert.equal(sync4.reason, 'not_modified');
  assert.equal(lastManifestIfNoneMatch, '"manifest-v2"');
  assert.equal(bundleFetchCount, 1);

  // 5. Bundle 304 handling when manifest revision bumps but bundle returns 304
  manifestEtag = '"manifest-v3"';
  manifestFeeds = {
    default: { version: 2, revision: 2, etag: '"bundle-default-v2"' },
    curated: { version: 2, revision: 1, etag: '"bundle-curated-v1"' },
  };
  forceBundle304 = true;
  const sync5 = await syncCorpus({ endpoint: 'https://corpus.typefeel.net/v1', store, fetch: mockFetch });
  assert.equal(sync5.success, true);
  assert.equal(sync5.updated, false);
  assert.equal(sync5.reason, 'not_modified');
  assert.equal(lastBundleIfNoneMatch, '"bundle-default-v1"');
  assert.equal(store.getMetadata().manifestEtag, '"manifest-v3"');
  assert.equal(bundleFetchCount, 2);

  // 6. Legacy cached client without manifestEtag omits If-None-Match on /manifest and persists manifestEtag
  const legacyStorage = createMockStorage({
    'typefeel.corpus.dynamic': JSON.stringify({
      version: 2,
      mode: 'cloud',
      feedId: 'default',
      availableFeeds: [],
      revision: 1,
      etag: '"bundle-default-v1"',
      entries: [passage],
    }),
  });
  const legacyStore = createCorpusStore({ storage: legacyStorage });
  assert.equal(legacyStore.getMetadata().manifestEtag, null);
  manifestEtag = '"manifest-v4"';
  manifestFeeds = {
    default: { version: 2, revision: 1, etag: '"bundle-default-v1"' },
  };
  const legacySync = await syncCorpus({ endpoint: 'https://corpus.typefeel.net/v1', store: legacyStore, fetch: mockFetch });
  assert.equal(lastManifestIfNoneMatch, null);
  assert.equal(legacySync.reason, 'up_to_date');
  assert.equal(legacyStore.getMetadata().manifestEtag, '"manifest-v4"');

  // 7. Switching to another cloud feed clears manifestEtag and etag and omits If-None-Match on /manifest
  legacyStore.setFeed('curated');
  assert.equal(legacyStore.getMetadata().etag, null);
  assert.equal(legacyStore.getMetadata().manifestEtag, null);
  manifestFeeds = {
    default: { version: 2, revision: 1, etag: '"bundle-default-v1"' },
    curated: { version: 2, revision: 1, etag: '"bundle-curated-v1"' },
  };
  await syncCorpus({ endpoint: 'https://corpus.typefeel.net/v1', store: legacyStore, fetch: mockFetch });
  assert.equal(lastManifestIfNoneMatch, null);
});
