import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile, readdir } from 'node:fs/promises';
import { initialLanguage, initialTheme, createLocale } from '../apps/web/src/preferences.js';
import { GUIDE_COPY } from '../apps/web/src/guide-copy.js';
import { dictionaries } from '../packages/practice/src/copy.js';

test('web language follows the browser unless a valid local choice exists', () => {
  const empty = { getItem: () => null };
  for (const id of ['zh-CN', 'zh-TW', 'zh-HK', 'ZH']) assert.equal(initialLanguage(empty, [id]), 'zh');
  for (const id of ['en-US', 'fr', 'ja']) assert.equal(initialLanguage(empty, [id, 'zh-CN']), 'en');
  assert.equal(initialLanguage({ getItem: () => 'en' }, ['zh-CN']), 'en');
  assert.equal(initialLanguage({ getItem: () => 'zh' }, ['en-US']), 'zh');
  assert.equal(initialLanguage({ getItem: () => 'invalid' }, ['en-US']), 'en');
  assert.equal(initialLanguage({ getItem() { throw Error(); } }, ['zh-CN']), 'zh');
});

test('appearance and locale changes handle invalid storage and dispose subscriptions', () => {
  assert.equal(initialTheme({ getItem: () => 'dark' }), 'dark');
  assert.equal(initialTheme({ getItem: () => 'other' }), 'system');
  assert.equal(initialTheme({ getItem() { throw Error(); } }), 'system');
  const locale = createLocale('zh'); let count = 0;
  const dispose = locale.subscribe(() => count++);
  locale.setLanguage('en'); locale.setLanguage('en'); locale.setLanguage('invalid');
  assert.equal(locale.getLocale().active, 'en'); assert.equal(count, 1);
  dispose(); locale.setLanguage('zh'); assert.equal(count, 1);
});

test('web and plugin bundles are compiled from the same practice source, corpus, styles and engines', async () => {
  const graphs = JSON.parse(await readFile(new URL('../dist/build-inputs.json', import.meta.url), 'utf8'));
  for (const path of ['packages/practice/src/create-practice.js', 'packages/practice/src/styles.js', 'packages/practice/src/copy.js', 'data/passages.json']) {
    assert.ok(graphs.web.includes(path), `web missing ${path}`);
    assert.ok(graphs['dsh-client'].includes(path), `plugin missing ${path}`);
  }
  for (const name of ['pinyin', 'jyutping', 'audio-player']) {
    const path = `packages/practice/src/${name}.js`;
    assert.ok(graphs.web.includes(path));
    assert.ok(Object.entries(graphs).some(([key, paths]) => key.startsWith('dsh-') && paths.includes(path)));
  }
  assert.equal(graphs.web.some(path => path.includes('packages/dsh-plugin/')), false);
  assert.equal(graphs['dsh-client'].some(path => path.includes('react-dom/')), false);
});

test('static web artifact has no DSH carrier, remote CDN or local source dependency', async () => {
  const html = await readFile(new URL('../dist/web/index.html', import.meta.url), 'utf8');
  assert.match(html, /字感 · Type Feel/);
  assert.match(html, /src="\/assets\/app-[A-Z0-9]+\.js"/);
  assert.doesNotMatch(html, /(?:src|href)="https?:/);
  const files = await readdir(new URL('../dist/web/assets', import.meta.url));
  for (const file of files.filter(name => name.endsWith('.js'))) {
    const source = await readFile(new URL('../dist/web/assets/' + file, import.meta.url), 'utf8');
    assert.doesNotMatch(source, /__DSH_TRANSPORT__|__ModuleLoader__|\/api\/typing-practice\/recent|\/Users\/yishan\//);
    for (const [, dependency] of source.matchAll(/(?:from|import\()\s*["'](\.\/[^"']+)["']/g)) assert.ok(files.includes(dependency.slice(2)), `missing ${dependency}`);
  }
  const notices = await readFile(new URL('../dist/web/THIRD_PARTY_NOTICES.txt', import.meta.url), 'utf8');
  for (const library of ['react', 'react-dom', 'pinyin-pro', 'to-jyutping', 'kbsim']) assert.ok(notices.includes(library));
  const headers = await readFile(new URL('../dist/web/_headers', import.meta.url), 'utf8');
  assert.match(headers, /Cache-Control:\s*public,\s*max-age=31536000,\s*immutable/);
  assert.match(headers, /X-Content-Type-Options:\s*nosniff/);
  assert.match(headers, /Referrer-Policy:\s*strict-origin-when-cross-origin/);
  const rootEntries = await readdir(new URL('../dist/web', import.meta.url));
  assert.equal(rootEntries.includes('.DS_Store'), false);
});

test('web and DSH share the game implementation without pulling web shell dependencies into the plugin', async () => {
  const graphs = JSON.parse(await readFile(new URL('../dist/build-inputs.json', import.meta.url), 'utf8'));
  for (const path of ['packages/practice/src/game/create-game.js', 'packages/practice/src/game/engine.js',
    'packages/practice/src/game/audio.js', 'packages/practice/src/game/effects.js', 'data/game-words.json']) {
    assert.ok(graphs.web.includes(path), `web missing ${path}`);
    assert.ok(graphs['dsh-client'].includes(path), `plugin missing ${path}`);
  }
  assert.equal(graphs['dsh-client'].some(path => path.includes('apps/web/') || path.includes('@vercel/analytics') || path.includes('react-dom/')), false);
  for (const key of ['web', 'dsh-client']) {
    for (const path of ['packages/practice/src/native-input.js', 'packages/practice/src/keyboard-sound.js']) assert.ok(graphs[key].includes(path));
  }
});

test('practice copy dictionaries have full zh/en key parity', () => {
  assert.deepEqual(Object.keys(dictionaries).sort(), ['en', 'zh']);
  assert.deepEqual(Object.keys(dictionaries.zh).sort(), Object.keys(dictionaries.en).sort());
});

test('onboarding guide copy has full zh/en parity for all three products', () => {
  assert.deepEqual(Object.keys(GUIDE_COPY).sort(), ['en', 'zh']);
  const zhKeys = Object.keys(GUIDE_COPY.zh).sort();
  const enKeys = Object.keys(GUIDE_COPY.en).sort();
  assert.deepEqual(zhKeys, enKeys);
  for (const lang of ['zh', 'en']) {
    const copy = GUIDE_COPY[lang];
    assert.deepEqual(Object.keys(copy.products).sort(), ['dsh', 'obsidian', 'web']);
    assert.deepEqual(Object.keys(copy.specimenSamples).sort(), ['en', 'yue', 'zh']);
    assert.equal(copy.specsHeaders.length, 4);
    assert.ok(copy.specsRows.length >= 4);
    for (const row of copy.specsRows) assert.equal(row.length, 4);
    for (const id of ['web', 'dsh', 'obsidian']) {
      assert.ok(copy.products[id].points.length >= 3);
      assert.ok(copy.products[id].steps.length >= 3);
    }
    assert.ok(copy.products.dsh.codes.length >= 1);
    assert.ok(copy.products.obsidian.codes.length >= 1);
  }
});

test('static guide page is built with local hashed assets and no remote CDN', async () => {
  const html = await readFile(new URL('../dist/web/guide/index.html', import.meta.url), 'utf8');
  assert.match(html, /字感 · Type Feel/);
  assert.match(html, /src="\/assets\/guide-[A-Z0-9]+\.js"/);
  assert.match(html, /href="\/assets\/guide-[A-Z0-9]+\.css"/);
  assert.doesNotMatch(html, /(?:src|href)="https?:/);
  const graphs = JSON.parse(await readFile(new URL('../dist/build-inputs.json', import.meta.url), 'utf8'));
  assert.ok(graphs.web.includes('apps/web/src/guide.js'));
  assert.equal(graphs.obsidian.some(path => path.includes('apps/web/')), false);
});
