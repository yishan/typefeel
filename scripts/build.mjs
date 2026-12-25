import { build } from 'esbuild';
import { readFile, readdir, writeFile, mkdir, cp, rm } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { resolve, relative } from 'node:path';
import { validateCorpus } from './check-corpus.mjs';
import { buildObsidian, createBrowserOptions, createBundledAudioPlugin, loadAudioBundle } from './build-obsidian.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const pluginRoot = resolve(root, 'packages/dsh-plugin');
const pluginManifest = JSON.parse(await readFile(resolve(pluginRoot, 'package.json'), 'utf8'));
const selected = ['--web', '--plugin', '--obsidian'].filter(flag => process.argv.includes(flag));
const builds = { web: !selected.length || selected.includes('--web'), plugin: !selected.length || selected.includes('--plugin'),
  obsidian: !selected.length || selected.includes('--obsidian') };
const dependencies = new Set();
const graphs = {};
console.log('Corpus:', validateCorpus());

function track(result, target) {
  graphs[target] = Object.keys(result.metafile.inputs).map(path => path.startsWith(root) ? relative(root, path) : path);
  for (const input of graphs[target]) {
    const name = /(?:^|\/)node_modules\/((?:@[^/]+\/)?[^/]+)/.exec(input)?.[1];
    if (name) dependencies.add(name);
  }
}

const { audioManifest, audioSource } = await loadAudioBundle(root);
const browserOptions = createBrowserOptions(root);
const bundledAudio = createBundledAudioPlugin(root, audioSource);

async function pluginBuild() {
  const out = resolve(root, 'dist/dsh-plugin');
  await rm(out, { recursive: true, force: true });
  await mkdir(out, { recursive: true });
  const host = await build({ absWorkingDir: root, entryPoints: ['packages/dsh-plugin/src/host.js'],
    bundle: true, platform: 'node', format: 'esm', target: 'node22', minify: true, charset: 'utf8',
    legalComments: 'inline', metafile: true, write: false });
  for (const output of Object.values(host.metafile.outputs)) {
    if (output.imports.some(item => !item.path.startsWith('node:'))) throw new Error('External Host runtime dependency');
  }
  track(host, 'dsh-host');
  await writeFile(resolve(out, 'index.js'), '// Generated from typefeel; do not edit.\n' + host.outputFiles[0].text);

  const client = await build({ ...browserOptions, entryPoints: ['packages/dsh-plugin/src/client.js'],
    loader: { '.svg': 'dataurl' }, format: 'cjs', write: false });
  track(client, 'dsh-client');
  await writeFile(resolve(out, 'client.js'), `// Generated from typefeel; do not edit.\nwindow.__ModuleLoader__.load({id:'${pluginManifest.name}',factory(require){const module={exports:{}};const exports=module.exports;\n${client.outputFiles[0].text}\nreturn module.exports.createPlugin(require('react'), name => require.async(name));}});\n`);
  for (const name of ['pinyin', 'jyutping', 'audio']) {
    const entry = name === 'audio' ? { stdin: { contents: audioSource, resolveDir: root, sourcefile: 'audio-generated.js' } }
      : { entryPoints: [`packages/practice/src/${name}.js`] };
    const chunk = await build({ ...browserOptions, ...entry, format: 'cjs', minify: true, write: false });
    track(chunk, `dsh-${name}`);
    await writeFile(resolve(out, `client.${name}.js`), `// Generated from typefeel; see THIRD_PARTY_NOTICES.md.\nwindow.__ModuleLoader__.load({id:'${pluginManifest.name}',chunk:'client.${name}.js',factory(require){const module={exports:{}};const exports=module.exports;\n${chunk.outputFiles[0].text}\nreturn module.exports;}});\n`);
  }
  const manifest = { ...pluginManifest };
  delete manifest.scripts;
  delete manifest.devDependencies;
  await writeFile(resolve(out, 'package.json'), JSON.stringify(manifest, null, 2) + '\n');
  for (const file of ['cordis.patch.yml', 'locale', 'icon.svg', 'README.md', 'README.en.md']) await cp(resolve(pluginRoot, file), resolve(out, file), { recursive: true });
  await cp(resolve(root, 'LICENSE'), resolve(out, 'LICENSE'));
}

async function webBuild() {
  const out = resolve(root, 'dist/web');
  await rm(out, { recursive: true, force: true });
  await mkdir(out, { recursive: true });
  const result = await build({ ...browserOptions, entryPoints: { app: 'apps/web/src/main.js', guide: 'apps/web/src/guide.js' },
    format: 'esm', splitting: true, minify: true, outdir: resolve(out, 'assets'),
    entryNames: '[name]-[hash]', chunkNames: '[name]-[hash]', assetNames: '[name]-[hash]',
    define: { 'process.env.NODE_ENV': '"production"' },
    plugins: [bundledAudio],
  });
  track(result, 'web');
  if (graphs.web.some(path => /packages\/(?:dsh-plugin|obsidian-plugin)\//.test(path))) throw new Error('Web build includes plugin adapter code');
  const entry = Object.entries(result.metafile.outputs).find(([, meta]) => meta.entryPoint === 'apps/web/src/main.js');
  if (!entry) throw new Error('Missing web entry');
  const script = '/' + relative(out, resolve(root, entry[0]));
  const css = entry[1].cssBundle ? '/' + relative(out, resolve(root, entry[1].cssBundle)) : null;
  const template = await readFile(resolve(root, 'apps/web/index.html'), 'utf8');
  await writeFile(resolve(out, 'index.html'), template.replace('<!-- APP -->', `${css ? `<link rel="stylesheet" href="${css}">` : ''}\n<script type="module" src="${script}"></script>`));
  const guideEntry = Object.entries(result.metafile.outputs).find(([, meta]) => meta.entryPoint === 'apps/web/src/guide.js');
  if (!guideEntry) throw new Error('Missing web guide entry');
  const guideScript = '/' + relative(out, resolve(root, guideEntry[0]));
  const guideCss = guideEntry[1].cssBundle ? '/' + relative(out, resolve(root, guideEntry[1].cssBundle)) : null;
  const guideTemplate = await readFile(resolve(root, 'apps/web/guide.html'), 'utf8');
  await mkdir(resolve(out, 'guide'), { recursive: true });
  await writeFile(resolve(out, 'guide/index.html'), guideTemplate.replace('<!-- GUIDE -->', `${guideCss ? `<link rel="stylesheet" href="${guideCss}">` : ''}\n<script type="module" src="${guideScript}"></script>`));
  await cp(resolve(root, 'apps/web/public'), out, {
    recursive: true,
    filter: src => !src.endsWith('/.DS_Store'),
  });
  await cp(resolve(root, 'LICENSE'), resolve(out, 'LICENSE.txt'));
}

// Obsidian installs only main.js, manifest.json and styles.css, so everything
// is one CommonJS file. Dynamic imports stay lazy: esbuild defers evaluating
// those modules until first use.
async function obsidianBuild() {
  const source = resolve(root, 'packages/obsidian-plugin');
  const out = resolve(root, 'dist/obsidian-plugin');
  await rm(out, { recursive: true, force: true });
  await mkdir(out, { recursive: true });
  const result = await buildObsidian({ root, outDir: out, audioSource, bundledAudio });
  track(result, 'obsidian');
  if (graphs.obsidian.some(path => /packages\/dsh-plugin\/|apps\/web\//.test(path))) throw new Error('Obsidian build includes another adapter');
  await cp(resolve(source, 'manifest.json'), resolve(out, 'manifest.json'));
  await cp(resolve(root, 'LICENSE'), resolve(out, 'LICENSE'));
}

if (builds.plugin) await pluginBuild();
if (builds.web) await webBuild();
if (builds.obsidian) await obsidianBuild();
let notices = '# Third-party notices\n\nType Feel is MIT licensed. Practice passages are original. Libraries and keyboard recordings are bundled with the application; no runtime CDN is used.\n';
for (const name of [...dependencies].sort()) {
  const directory = resolve(root, 'node_modules', name);
  const manifest = JSON.parse(await readFile(resolve(directory, 'package.json'), 'utf8'));
  const license = (await readdir(directory)).find(file => /^licen[cs]e(?:[.-].*)?$/i.test(file));
  if (!license) throw new Error(`Missing license: ${name}`);
  notices += `\n## ${name} ${manifest.version}\n\n${await readFile(resolve(directory, license), 'utf8')}\n`;
}
notices += `\n## kbsim keyboard recordings\n\n${audioManifest.repository}/tree/${audioManifest.revision}/src/assets/audio\n\n${await readFile(resolve(root, 'assets/audio/kbsim/LICENSE.md'), 'utf8')}\n`;
if (builds.plugin) await writeFile(resolve(root, 'dist/dsh-plugin/THIRD_PARTY_NOTICES.md'), notices);
if (builds.web) await writeFile(resolve(root, 'dist/web/THIRD_PARTY_NOTICES.txt'), notices);
if (builds.obsidian) await writeFile(resolve(root, 'dist/obsidian-plugin/THIRD_PARTY_NOTICES.md'), notices);
await writeFile(resolve(root, 'dist/build-inputs.json'), JSON.stringify(graphs, null, 2) + '\n');
console.log('Built', Object.keys(graphs).join(', '));
