const CACHE_CONTROL = 'public, max-age=86400, stale-while-revalidate=604800';

export async function handleCorpus(feedId, request, env) {
  if (!/^[a-z0-9_-]+$/.test(feedId)) {
    return new Response(JSON.stringify({ error: 'invalid_feed_id' }), {
      status: 400,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  const objectKey = `feeds/${feedId}.json`;
  const object = await env.CORPUS_BUCKET.get(objectKey);

  if (!object) {
    return new Response(JSON.stringify({ error: 'feed_not_found', feedId }), {
      status: 404,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  const etag = object.httpEtag || `W/"${object.customMetadata?.sha256 || object.version}"`;

  const clientEtag = request.headers.get('If-None-Match');
  if (clientEtag && clientEtag === etag) {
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
