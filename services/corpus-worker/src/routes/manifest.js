import { computeEtag } from '../lib/etag.js';

const CACHE_CONTROL = 'public, max-age=3600, stale-while-revalidate=86400';

export async function handleManifest(request, env) {
  const clientEtag = request.headers.get('If-None-Match');
  const object = clientEtag
    ? await env.CORPUS_BUCKET.get('manifest.json', { onlyIf: request.headers })
    : await env.CORPUS_BUCKET.get('manifest.json');

  if (!object) {
    // If no manifest has been uploaded yet, return an empty template
    const defaultManifest = {
      schemaVersion: 1,
      updatedAt: new Date().toISOString(),
      feeds: {},
    };
    const body = JSON.stringify(defaultManifest, null, 2);
    const etag = await computeEtag(body);
    return new Response(body, {
      status: 200,
      headers: {
        'Content-Type': 'application/json; charset=utf-8',
        'ETag': etag,
        'Cache-Control': CACHE_CONTROL,
      },
    });
  }

  const etag = object.httpEtag || `W/"${object.customMetadata?.sha256 || object.version}"`;

  if (!('body' in object) || object.body == null || (clientEtag && clientEtag === etag)) {
    return new Response(null, {
      status: 304,
      headers: {
        'ETag': etag,
        'Cache-Control': CACHE_CONTROL,
      },
    });
  }

  return new Response(object.body, {
    status: 200,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'ETag': etag,
      'Cache-Control': CACHE_CONTROL,
    },
  });
}
