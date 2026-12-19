import { handleManifest } from './routes/manifest.js';
import { handleCorpus } from './routes/corpus.js';
import { handlePublish } from './routes/publish.js';

const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization, If-None-Match',
  'Access-Control-Expose-Headers': 'ETag',
};

export default {
  async fetch(request, env, ctx) {
    if (request.method === 'OPTIONS') {
      return new Response(null, { headers: CORS_HEADERS });
    }

    const url = new URL(request.url);
    const pathname = url.pathname;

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

      // Append CORS headers
      const headers = new Headers(response.headers);
      for (const [key, value] of Object.entries(CORS_HEADERS)) {
        headers.set(key, value);
      }
      return new Response(response.body, {
        status: response.status,
        statusText: response.statusText,
        headers,
      });
    } catch (err) {
      return new Response(JSON.stringify({ error: 'internal_error', message: err.message }), {
        status: 500,
        headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' },
      });
    }
  },
};
