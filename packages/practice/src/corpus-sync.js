import corpus from '../../../data/passages.json' with { type: 'json' };
import { LANGUAGES, measure, normalizeText, qualityIssues } from './text-policy.js';
import { TEXT_LENGTHS, PASSAGE_LENGTHS } from './passage-lengths.js';

export const DEFAULT_CORPUS_ENDPOINT = 'https://typefeel-corpus-worker.liyishan.workers.dev/v1';
export const DEFAULT_STORAGE_KEY = 'typefeel.corpus.dynamic';

/**
 * Validates a remote corpus bundle against Type Feel length policies,
 * canonical typography, and quality gate rules.
 */
export function validateCorpusBundle(data) {
  const errors = [];
  if (!data || typeof data !== 'object') return { valid: false, errors: ['invalid_bundle_root'] };
  if (data.version !== 2) errors.push(`unsupported_version:${data.version}`);
  if (!Array.isArray(data.entries)) return { valid: false, errors: ['entries_not_array'] };

  const ids = new Set();
  const validEntries = [];

  for (let i = 0; i < data.entries.length; i++) {
    const entry = data.entries[i];
    const prefix = `entry[${i}]`;
    if (!entry || typeof entry !== 'object') {
      errors.push(`${prefix}:not_an_object`);
      continue;
    }
    const { id, language, topic, family, length, text } = entry;
    if (typeof id !== 'string' || !id) {
      errors.push(`${prefix}:missing_id`);
      continue;
    }
    if (ids.has(id)) {
      errors.push(`${id}:duplicate_id`);
      continue;
    }
    ids.add(id);

    if (!LANGUAGES.includes(language)) {
      errors.push(`${id}:invalid_language:${language}`);
      continue;
    }
    if (!TEXT_LENGTHS.includes(length)) {
      errors.push(`${id}:invalid_length:${length}`);
      continue;
    }
    if (typeof text !== 'string' || !text.trim()) {
      errors.push(`${id}:empty_text`);
      continue;
    }
    if (typeof topic !== 'string' || !topic) {
      errors.push(`${id}:missing_topic`);
      continue;
    }
    if (typeof family !== 'string' || !family) {
      errors.push(`${id}:missing_family`);
      continue;
    }

    // Typography check
    if (text !== normalizeText(text, language)) {
      errors.push(`${id}:noncanonical_typography`);
      continue;
    }

    // Length check
    const count = measure(text, language);
    const [min, max] = PASSAGE_LENGTHS[length][language];
    if (count < min || count > max) {
      errors.push(`${id}:length_out_of_bounds:${count}(expected:${min}-${max})`);
      continue;
    }

    // Quality gate
    const issues = qualityIssues(text, language);
    if (issues.length) {
      errors.push(`${id}:${issues.join(',')}`);
      continue;
    }

    validEntries.push(entry);
  }

  if (errors.length) {
    return { valid: false, errors, validEntries };
  }
  return { valid: true, errors: [], validEntries };
}

/**
 * Creates a local corpus store to manage cached dynamic passages.
 */
export function createCorpusStore({
  storage = (typeof window !== 'undefined' ? window.localStorage : null),
  storageKey = DEFAULT_STORAGE_KEY,
  fallbackCorpus = corpus,
} = {}) {
  let cached = null;
  const listeners = new Set();

  const hasEntries = state => state?.version === 2 && Array.isArray(state.entries) && state.entries.length > 0;

  function load() {
    if (!storage) return fallbackCorpus.entries;
    try {
      const raw = storage.getItem(storageKey);
      if (!raw) return fallbackCorpus.entries;
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === 'object' && (
        hasEntries(parsed)
        || parsed.mode === 'offline'
        || parsed.mode === 'cloud'
        || Array.isArray(parsed.availableFeeds)
      )) {
        cached = parsed;
        return hasEntries(parsed) && parsed.mode !== 'offline' ? parsed.entries : fallbackCorpus.entries;
      }
    } catch {
      // Storage unavailable, quota error or JSON parse failure
    }
    return fallbackCorpus.entries;
  }

  return {
    subscribe(fn) {
      if (typeof fn !== 'function') return () => {};
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    getEntries() {
      if (!cached) load();
      if (cached?.mode === 'offline' || !hasEntries(cached)) return fallbackCorpus.entries;
      return cached.entries;
    },
    getMetadata() {
      if (!cached) load();
      if (cached?.mode === 'offline') {
        return {
          isDynamic: false,
          mode: 'offline',
          feedId: 'offline',
          availableFeeds: cached.availableFeeds || [],
          version: fallbackCorpus.version,
          revision: 0,
          etag: null,
          manifestEtag: null,
          lastChecked: cached.lastChecked || null,
          count: fallbackCorpus.entries.length,
        };
      }
      if (!cached || !hasEntries(cached)) {
        return {
          isDynamic: false,
          mode: 'cloud',
          feedId: cached?.feedId || 'default',
          availableFeeds: cached?.availableFeeds || [],
          version: fallbackCorpus.version,
          revision: 0,
          etag: null,
          manifestEtag: cached?.manifestEtag || null,
          lastChecked: cached?.lastChecked || null,
          count: fallbackCorpus.entries.length,
        };
      }
      return {
        isDynamic: true,
        mode: 'cloud',
        version: cached.version,
        revision: cached.revision || 0,
        feedId: cached.feedId || 'default',
        availableFeeds: cached.availableFeeds || [],
        etag: cached.etag || null,
        manifestEtag: cached.manifestEtag || null,
        updatedAt: cached.updatedAt || null,
        lastChecked: cached.lastChecked || null,
        count: cached.entries.length,
      };
    },
    setFeed(nextFeedId) {
      if (!cached) load();
      const prev = cached || {};
      const availableFeeds = Array.isArray(prev.availableFeeds) ? prev.availableFeeds : [];
      if (nextFeedId === 'offline') {
        const next = {
          version: 2,
          mode: 'offline',
          feedId: prev.feedId && prev.feedId !== 'offline' ? prev.feedId : 'default',
          availableFeeds,
          revision: prev.revision || 0,
          updatedAt: prev.updatedAt || null,
          lastChecked: prev.lastChecked || null,
          etag: prev.etag || null,
          manifestEtag: prev.manifestEtag || null,
          entries: Array.isArray(prev.entries) ? prev.entries : [],
        };
        cached = next;
        try { storage?.setItem(storageKey, JSON.stringify(next)); } catch {}
        listeners.forEach(fn => { try { fn(cached); } catch {} });
        return true;
      }
      const targetFeed = nextFeedId || 'default';
      const feedChanged = Boolean(prev.feedId && prev.feedId !== targetFeed);
      const next = {
        version: 2,
        mode: 'cloud',
        feedId: targetFeed,
        availableFeeds,
        revision: feedChanged ? 0 : (prev.revision || 0),
        updatedAt: feedChanged ? null : (prev.updatedAt || null),
        lastChecked: feedChanged ? null : (prev.lastChecked || null),
        etag: feedChanged ? null : (prev.etag || null),
        manifestEtag: feedChanged ? null : (prev.manifestEtag || null),
        entries: feedChanged ? [] : (Array.isArray(prev.entries) ? prev.entries : []),
      };
      cached = next;
      try { storage?.setItem(storageKey, JSON.stringify(next)); } catch {}
      listeners.forEach(fn => { try { fn(cached); } catch {} });
      return true;
    },
    setAvailableFeeds(feeds) {
      if (!Array.isArray(feeds)) return;
      if (!cached) load();
      const normalized = feeds
        .filter(f => f && typeof f.id === 'string' && f.id)
        .map(f => ({
          id: f.id,
          name: typeof f.name === 'string' && f.name ? f.name : f.id,
          description: typeof f.description === 'string' ? f.description : '',
          revision: Number.isFinite(f.revision) ? f.revision : 1,
        }));
      const prev = cached || {
        version: 2,
        mode: 'cloud',
        feedId: 'default',
        revision: 0,
        etag: null,
        manifestEtag: null,
        entries: [],
      };
      if (JSON.stringify(prev.availableFeeds || []) === JSON.stringify(normalized)) return;
      const next = { ...prev, availableFeeds: normalized };
      cached = next;
      try { storage?.setItem(storageKey, JSON.stringify(next)); } catch {}
      listeners.forEach(fn => { try { fn(cached); } catch {} });
    },
    save(bundle, { etag = null, manifestEtag = null, feedId = 'default' } = {}) {
      if (!storage) return false;
      if (!cached) load();
      try {
        const payload = {
          version: bundle.version || 2,
          mode: 'cloud',
          feedId: bundle.feedId || feedId,
          availableFeeds: cached?.availableFeeds || [],
          revision: bundle.revision || 1,
          updatedAt: bundle.updatedAt || new Date().toISOString(),
          lastChecked: Date.now(),
          etag,
          manifestEtag,
          entries: bundle.entries,
        };
        storage.setItem(storageKey, JSON.stringify(payload));
        cached = payload;
        listeners.forEach(fn => { try { fn(cached); } catch {} });
        return true;
      } catch {
        return false;
      }
    },
    updateLastChecked({ manifestEtag } = {}) {
      if (!cached) load();
      if (!cached || !storage) return;
      try {
        cached.lastChecked = Date.now();
        if (manifestEtag) {
          cached.manifestEtag = manifestEtag;
        }
        storage.setItem(storageKey, JSON.stringify(cached));
      } catch {
        // Ignore storage errors on metadata touch
      }
    },
    clear() {
      cached = null;
      if (!storage) return;
      try {
        storage.removeItem(storageKey);
        listeners.forEach(fn => { try { fn(null); } catch {} });
      } catch {
        // Ignore storage removal errors
      }
    },
  };
}

/**
 * Syncs the local corpus cache with the remote upstream worker in the background.
 */
export async function syncCorpus({
  endpoint = DEFAULT_CORPUS_ENDPOINT,
  store,
  feed,
  signal,
  force = false,
  minIntervalMs = 0,
  fetch = (typeof globalThis !== 'undefined' ? globalThis.fetch : null),
} = {}) {
  if (!store || typeof fetch !== 'function') {
    return { success: false, updated: false, reason: 'missing_store_or_fetch' };
  }

  const meta = store.getMetadata();
  if (!force && meta.mode === 'offline') {
    return { success: true, updated: false, reason: 'offline_mode' };
  }
  const targetFeed = feed || (meta.feedId && meta.feedId !== 'offline' ? meta.feedId : 'default');
  if (!force && meta.lastChecked && Date.now() - meta.lastChecked < minIntervalMs) {
    return { success: true, updated: false, reason: 'recently_checked' };
  }
  const manifestUrl = `${endpoint.replace(/\/+$/, '')}/manifest`;

  try {
    const headers = {};
    if (meta.manifestEtag && meta.isDynamic && meta.feedId === targetFeed) {
      headers['If-None-Match'] = meta.manifestEtag;
    }

    const manifestRes = await fetch(manifestUrl, { headers, signal });

    // 304 Not Modified
    if (manifestRes.status === 304) {
      const nextManifestEtag = manifestRes.headers?.get?.('ETag') || null;
      store.updateLastChecked(nextManifestEtag ? { manifestEtag: nextManifestEtag } : undefined);
      return { success: true, updated: false, reason: 'not_modified' };
    }

    if (!manifestRes.ok) {
      return { success: false, updated: false, reason: 'manifest_fetch_failed', status: manifestRes.status };
    }

    const manifestEtag = manifestRes.headers?.get?.('ETag') || null;
    const manifest = await manifestRes.json();
    if (manifest?.feeds && typeof manifest.feeds === 'object') {
      const feedsList = Object.entries(manifest.feeds).map(([id, f]) => ({
        id,
        name: f.name || id,
        description: f.description || '',
        revision: f.revision || 1,
      }));
      store.setAvailableFeeds?.(feedsList);
    }

    const feedMeta = manifest?.feeds?.[targetFeed];
    if (!feedMeta) {
      return { success: false, updated: false, reason: 'feed_not_found_in_manifest' };
    }

    // Check if client already has this revision
    if (meta.isDynamic && meta.feedId === targetFeed && meta.revision >= feedMeta.revision && meta.etag === feedMeta.etag) {
      store.updateLastChecked(manifestEtag ? { manifestEtag } : undefined);
      return { success: true, updated: false, reason: 'up_to_date' };
    }

    // Fetch bundle
    const bundleUrl = feedMeta.url?.startsWith('http')
      ? feedMeta.url
      : `${endpoint.replace(/\/+$/, '')}/corpora/${targetFeed}.json`;

    const bundleHeaders = {};
    if (meta.etag && meta.isDynamic && meta.feedId === targetFeed) {
      bundleHeaders['If-None-Match'] = meta.etag;
    }

    const bundleRes = await fetch(bundleUrl, { headers: bundleHeaders, signal });
    if (bundleRes.status === 304) {
      store.updateLastChecked(manifestEtag ? { manifestEtag } : undefined);
      return { success: true, updated: false, reason: 'not_modified' };
    }
    if (!bundleRes.ok) {
      return { success: false, updated: false, reason: 'bundle_fetch_failed', status: bundleRes.status };
    }

    const bundle = await bundleRes.json();
    const validation = validateCorpusBundle(bundle);
    if (!validation.valid) {
      return {
        success: false,
        updated: false,
        reason: 'validation_failed',
        errors: validation.errors,
      };
    }

    const etag = bundleRes.headers?.get?.('ETag') || feedMeta.etag || null;
    const saved = store.save(bundle, { etag, manifestEtag, feedId: targetFeed });
    if (!saved) {
      return { success: false, updated: false, reason: 'storage_save_failed' };
    }

    return {
      success: true,
      updated: true,
      feedId: targetFeed,
      revision: bundle.revision || feedMeta.revision || 1,
      count: bundle.entries.length,
    };
  } catch (err) {
    if (signal?.aborted) {
      return { success: false, updated: false, reason: 'aborted' };
    }
    return { success: false, updated: false, reason: 'network_error', error: err.message };
  }
}
