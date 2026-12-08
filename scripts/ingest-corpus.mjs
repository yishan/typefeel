import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { extname, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ingestCorpus } from '../packages/practice/src/corpus-ingest.js';

const root = fileURLToPath(new URL('..', import.meta.url));
const DEFAULT_PASSAGES_PATH = resolve(root, 'data/passages.json');

function printHelp() {
  console.log(`Usage:
  node scripts/ingest-corpus.mjs <input...> [options]

Options:
  --merge [file]        Merge with existing bundle (defaults to data/passages.json)
  --language <id>       Default language: auto | en | zh | yue (default: zh)
  --topic <name>        Default topic tag (default: notes)
  --revision <num>      Explicit bundle revision number
  --out <file>          Output JSON file path
  --dry-run             Validate and report without writing output
  -h, --help            Show this help
`);
}

function parseArgs(argv) {
  const opts = {
    inputs: [],
    mergePath: null,
    defaultLanguage: 'zh',
    defaultTopic: 'notes',
    revision: undefined,
    outPath: null,
    dryRun: false,
    help: false,
  };

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '-h' || arg === '--help') {
      opts.help = true;
    } else if (arg === '--dry-run') {
      opts.dryRun = true;
    } else if (arg.startsWith('--merge=')) {
      opts.mergePath = arg.slice('--merge='.length) || DEFAULT_PASSAGES_PATH;
    } else if (arg === '--merge') {
      const next = argv[i + 1];
      const hasOtherInput = opts.inputs.length > 0 || argv.slice(i + 2).some(v => !v.startsWith('-'));
      if (next && !next.startsWith('-') && next.endsWith('.json') && hasOtherInput) {
        opts.mergePath = next;
        i++;
      } else {
        opts.mergePath = DEFAULT_PASSAGES_PATH;
      }
    } else if (arg.startsWith('--language=')) {
      opts.defaultLanguage = arg.slice('--language='.length);
    } else if (arg === '--language' && argv[i + 1]) {
      opts.defaultLanguage = argv[++i];
    } else if (arg.startsWith('--topic=')) {
      opts.defaultTopic = arg.slice('--topic='.length);
    } else if (arg === '--topic' && argv[i + 1]) {
      opts.defaultTopic = argv[++i];
    } else if (arg.startsWith('--revision=')) {
      opts.revision = Number(arg.slice('--revision='.length));
    } else if (arg === '--revision' && argv[i + 1]) {
      opts.revision = Number(argv[++i]);
    } else if (arg.startsWith('--out=')) {
      opts.outPath = arg.slice('--out='.length);
    } else if (arg === '--out' && argv[i + 1]) {
      opts.outPath = argv[++i];
    } else if (!arg.startsWith('-')) {
      opts.inputs.push(arg);
    } else {
      throw new Error(`Unknown option: ${arg}`);
    }
  }
  return opts;
}

async function loadInputFile(filePath) {
  const absPath = resolve(process.cwd(), filePath);
  const raw = await readFile(absPath, 'utf8');
  const ext = extname(absPath).toLowerCase();

  if (ext === '.json') {
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed)) return parsed;
    if (Array.isArray(parsed?.entries)) return parsed.entries;
    return [parsed];
  }
  if (ext === '.jsonl' || ext === '.ndjson') {
    return raw
      .split(/\r?\n/)
      .map(line => line.trim())
      .filter(Boolean)
      .map(line => JSON.parse(line));
  }
  if (ext === '.md' || ext === '.markdown') {
    return [{ markdown: raw }];
  }
  if (/^\s*---\s*$/m.test(raw)) {
    return raw.split(/^\s*---\s*$/m).map(chunk => chunk.trim()).filter(Boolean);
  }
  return [raw];
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help || opts.inputs.length === 0) {
    printHelp();
    if (!opts.help) process.exitCode = 1;
    return;
  }

  let baseBundle = null;
  if (opts.mergePath) {
    const resolvedBase = resolve(process.cwd(), opts.mergePath);
    baseBundle = JSON.parse(await readFile(resolvedBase, 'utf8'));
  }

  const allItems = [];
  for (const inputPath of opts.inputs) {
    const loaded = await loadInputFile(inputPath);
    allItems.push(...loaded);
  }

  const revision = Number.isFinite(opts.revision) ? opts.revision : undefined;
  const result = ingestCorpus(allItems, {
    baseBundle,
    defaultLanguage: opts.defaultLanguage,
    defaultTopic: opts.defaultTopic,
    revision,
  });

  console.log(`Added: ${result.addedEntries.length} entries (${result.bundle.entries.length} total)`);
  console.log('Stats:', JSON.stringify(result.stats));
  if (result.skipped.length) {
    console.log(`Skipped ${result.skipped.length} item(s):`, JSON.stringify(result.skipped));
  }

  if (!result.valid) {
    console.error('Validation errors:\n' + result.errors.join('\n'));
    process.exitCode = 1;
    return;
  }

  if (opts.dryRun) {
    console.log('Dry run complete. No file written.');
    return;
  }

  if (opts.outPath) {
    const outAbs = resolve(process.cwd(), opts.outPath);
    await mkdir(dirname(outAbs), { recursive: true });
    await writeFile(outAbs, JSON.stringify(result.bundle, null, 2) + '\n', 'utf8');
    console.log(`Wrote bundle to ${outAbs}`);
  } else {
    console.log('Tip: pass --out <file> to write the validated bundle.');
  }
}

main().catch(err => {
  console.error('Ingest failed:', err.message);
  process.exit(1);
});
