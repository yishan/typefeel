import { validateCorpusBundle } from '../../../../packages/practice/src/corpus-validator.js';
import { computeEtag } from '../lib/etag.js';

async function timingSafeEqualStrings(a, b) {
  const encoder = new TextEncoder();
  const [digestA, digestB] = await Promise.all([
    crypto.subtle.digest('SHA-256', encoder.encode(a)),
    crypto.subtle.digest('SHA-256', encoder.encode(b)),
  ]);
  const bytesA = new Uint8Array(digestA);
  const bytesB = new Uint8Array(digestB);

  if (typeof crypto.subtle.timingSafeEqual === 'function') {
    return crypto.subtle.timingSafeEqual(bytesA, bytesB);
  }

  let diff = 0;
  for (let i = 0; i < bytesA.length; i += 1) {
    diff |= bytesA[i] ^ bytesB[i];
  }
  return diff === 0;
}

export async function handlePublish(request, env) {
  // Check authorization
  const expectedToken = env.ADMIN_TOKEN;
  const authHeader = (request.headers.get('Authorization') || '').trim();
  const match = authHeader.match(/^Bearer\s+(\S+)$/i);

  if (
    typeof expectedToken !== 'string' ||
    expectedToken.length === 0 ||
    !match ||
    !(await timingSafeEqualStrings(match[1], expectedToken))
  ) {
    return new Response(JSON.stringify({ error: 'unauthorized' }), {
      status: 401,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  let body;
  try {
    body = await request.json();
  } catch {
    return new Response(JSON.stringify({ error: 'invalid_json_body' }), {
      status: 400,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  const { feedId, bundle, name, description } = body || {};
  if (!feedId || !/^[a-z0-9_-]+$/.test(feedId)) {
    return new Response(JSON.stringify({ error: 'invalid_feed_id' }), {
      status: 400,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  // Validate bundle content
  const validation = validateCorpusBundle(bundle, { checkProgression: true });
  if (!validation.valid) {
    return new Response(JSON.stringify({
      error: 'validation_failed',
      errors: validation.errors,
    }), {
      status: 422,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  // Calculate statistics
  const stats = {};
  for (const entry of bundle.entries) {
    stats[entry.language] ??= { short: 0, medium: 0, long: 0 };
    stats[entry.language][entry.length] = (stats[entry.language][entry.length] || 0) + 1;
  }

  const bundleJson = JSON.stringify(bundle, null, 2);
  const bundleEtag = await computeEtag(bundleJson);

  // Read existing manifest or initialize
  let manifest = { schemaVersion: 1, updatedAt: new Date().toISOString(), feeds: {} };
  const existingManifestObj = await env.CORPUS_BUCKET.get('manifest.json');
  if (existingManifestObj) {
    try {
      manifest = await existingManifestObj.json();
    } catch {
      // Use fallback template
    }
  }

  const prevFeed = manifest.feeds?.[feedId];
  const revision = bundle.revision || (prevFeed ? prevFeed.revision + 1 : 1);
  bundle.revision = revision;
  bundle.updatedAt = new Date().toISOString();

  // Save corpus bundle to R2
  await env.CORPUS_BUCKET.put(`feeds/${feedId}.json`, bundleJson, {
    httpMetadata: {
      contentType: 'application/json; charset=utf-8',
    },
    customMetadata: {
      sha256: bundleEtag.replace(/[W/"]/g, ''),
      revision: String(revision),
    },
  });

  // Update manifest
  manifest.updatedAt = new Date().toISOString();
  manifest.feeds[feedId] = {
    name: name || prevFeed?.name || feedId,
    description: description || prevFeed?.description || '',
    version: bundle.version || 2,
    revision,
    etag: bundleEtag,
    languages: Object.keys(stats),
    stats,
    updatedAt: new Date().toISOString(),
    url: `/v1/corpora/${feedId}.json`,
  };

  const manifestJson = JSON.stringify(manifest, null, 2);
  await env.CORPUS_BUCKET.put('manifest.json', manifestJson, {
    httpMetadata: {
      contentType: 'application/json; charset=utf-8',
    },
  });

  return new Response(JSON.stringify({
    success: true,
    feedId,
    revision,
    etag: bundleEtag,
    stats,
    updatedAt: manifest.updatedAt,
  }), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  });
}
