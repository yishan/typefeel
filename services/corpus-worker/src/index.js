import { handleManifest } from './routes/manifest.js';
import { handleCorpus } from './routes/corpus.js';
import { handlePublish } from './routes/publish.js';

const PUBLIC_CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, HEAD, OPTIONS',
  'Access-Control-Allow-Headers': 'If-None-Match',
  'Access-Control-Expose-Headers': 'ETag',
};

function isPublicRoute(pathname) {
  return (
    pathname === '/' ||
    pathname === '/health' ||
    pathname === '/v1/manifest' ||
    pathname === '/v1/manifest.json' ||
    pathname.startsWith('/v1/corpora/')
  );
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const pathname = url.pathname;
    const isPublic = isPublicRoute(pathname);

    if (request.method === 'OPTIONS') {
      if (isPublic) {
        return new Response(null, { status: 204, headers: PUBLIC_CORS_HEADERS });
      }
      return new Response(null, { status: 405 });
    }

    const isRead = request.method === 'GET' || request.method === 'HEAD';

    try {
      let response;
      if (isRead && (pathname === '/v1/manifest' || pathname === '/v1/manifest.json')) {
        response = await handleManifest(request, env);
      } else if (isRead && pathname.startsWith('/v1/corpora/')) {
        const feedId = pathname.replace(/^\/v1\/corpora\//, '').replace(/\.json$/, '');
        response = await handleCorpus(feedId, request, env);
      } else if (request.method === 'POST' && pathname === '/v1/admin/publish') {
        response = await handlePublish(request, env);
      } else if (pathname === '/' || pathname === '/health') {
        response = new Response(JSON.stringify({ status: 'ok', service: 'typefeel-corpus-worker' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      } else {
        response = new Response(JSON.stringify({ error: 'not_found', path: pathname }), {
          status: 404,
          headers: { 'Content-Type': 'application/json' },
        });
      }

      if (!isPublic) {
        return response;
      }

      // Append public read-only CORS headers
      const headers = new Headers(response.headers);
      for (const [key, value] of Object.entries(PUBLIC_CORS_HEADERS)) {
        headers.set(key, value);
      }
      return new Response(response.body, {
        status: response.status,
        statusText: response.statusText,
        headers,
      });
    } catch (err) {
      console.error('Unhandled corpus worker error:', err);
      const headers = isPublic
        ? { ...PUBLIC_CORS_HEADERS, 'Content-Type': 'application/json' }
        : { 'Content-Type': 'application/json' };
      return new Response(JSON.stringify({ error: 'internal_error' }), {
        status: 500,
        headers,
      });
    }
  },
};
