import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../..', import.meta.url));

/**
 * Usage:
 *   ADMIN_TOKEN=xxx node scripts/publish.mjs [--endpoint https://typefeel-corpus-worker.liyishan.workers.dev] [--file data/passages.json] [--feed default] [--name "..."] [--description "..."]
 */
async function main() {
  const args = process.argv.slice(2);
  const getArg = (flag, fallback) => {
    const idx = args.indexOf(flag);
    return idx !== -1 && args[idx + 1] ? args[idx + 1] : fallback;
  };

  const endpoint = getArg('--endpoint', process.env.CORPUS_ENDPOINT || 'https://typefeel-corpus-worker.liyishan.workers.dev');
  const filePath = getArg('--file', resolve(root, 'data/passages.json'));
  const feedId = getArg('--feed', 'default');
  const customName = getArg('--name', null);
  const customDescription = getArg('--description', null);

  let token = process.env.ADMIN_TOKEN;
  if (!token) {
    try {
      token = (await readFile(resolve(root, 'services/corpus-worker/.admin-token'), 'utf8')).trim();
    } catch {
      // Fallback file absent or unreadable
    }
  }

  if (!token) {
    console.error('Error: ADMIN_TOKEN environment variable or services/corpus-worker/.admin-token is required to publish.');
    process.exit(1);
  }

  console.log(`Reading corpus from ${filePath}...`);
  const raw = await readFile(filePath, 'utf8');
  const bundle = JSON.parse(raw);

  console.log(`Publishing feed "${feedId}" to ${endpoint}/v1/admin/publish (${bundle.entries?.length || 0} entries)...`);
  const response = await fetch(`${endpoint.replace(/\/+$/, '')}/v1/admin/publish`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Authorization': `Bearer ${token}`,
    },
    body: JSON.stringify({
      feedId,
      name: customName || (feedId === 'default' ? 'Type Feel Default' : feedId),
      description: customDescription || bundle.provenance?.description || 'Curated typing practice corpus',
      bundle,
    }),
  });

  const result = await response.json();
  if (!response.ok) {
    console.error('Publish failed:', result);
    process.exit(1);
  }

  console.log('Successfully published:');
  console.log(JSON.stringify(result, null, 2));
}

main().catch(err => {
  console.error('Unexpected error:', err);
  process.exit(1);
});
