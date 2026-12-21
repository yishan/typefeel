import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { access, mkdtemp, readFile, rm, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import vm from 'node:vm';
import { CSS as practiceCSS } from '../packages/practice/src/styles.js';
import { CSS as gameCSS } from '../packages/practice/src/game/styles.js';
import { hostTheme } from '../packages/dsh-plugin/src/theme.js';
import { obsidianTheme, obsidianStyles } from '../packages/obsidian-plugin/src/theme.js';
import { scopeCSS } from '../packages/obsidian-plugin/src/scope-css.js';
import { containedLayout } from '../packages/practice/src/host-layout.js';
import * as platform from '../packages/obsidian-plugin/src/platform.js';
import { createBrowserOptions, sanitizeObsidianCode } from '../scripts/build-obsidian.mjs';
import { createExportPackageJson, stageObsidianExport } from '../scripts/export-obsidian.mjs';

const execFileAsync = promisify(execFile);
const repoRoot = fileURLToPath(new URL('..', import.meta.url));
const dist = fileURLToPath(new URL('../dist/obsidian-plugin/', import.meta.url));
const source = fileURLToPath(new URL('../packages/obsidian-plugin/', import.meta.url));

// A minimal stand-in for Obsidian's module: records what the plugin registers.
function loadPlugin(code, language = 'zh', data = null) {
  const registered = { views: [], commands: [], ribbons: [], events: [], settingTabs: [] };
  class Component { registerEvent(ref) { registered.events.push(ref); } }
  class ItemView extends Component { constructor(leaf) { super(); this.leaf = leaf; this.app = leaf.app; } getState() { return {}; } async setState() {} }
  // Mirrors Obsidian's Scope.handleKey: a keyed handler always ends the search;
  // a catch-all handler returning undefined defers to the parent scope.
  class Scope {
    constructor(parent) { this.parent = parent; this.keys = []; }
    register(modifiers, key, func) { const handler = { modifiers, key, func }; this.keys.push(handler); return handler; }
    handleKey(event, info) {
      for (const handler of this.keys) {
        const result = handler.func(event, info);
        if (result !== undefined || handler.key !== null || handler.modifiers !== null) return result;
      }
      return this.parent?.handleKey(event, info);
    }
  }
  class Plugin extends Component {
    constructor() {
      super();
      const on = (target, name) => `${target}:${name}`;
      this.app = { workspace: { on: name => on('workspace', name) }, vault: { on: name => on('vault', name) } };
    }
    registerView(type, create) { registered.views.push({ type, create }); }
    addCommand(command) { registered.commands.push(command); return command; }
    addRibbonIcon(icon, title, callback) { registered.ribbons.push({ icon, title, callback }); }
    addSettingTab(tab) { registered.settingTabs.push(tab); }
    async loadData() { return data; }
  }
  class PluginSettingTab { constructor(app, plugin) { this.app = app; this.plugin = plugin; this.containerEl = {}; } }
  class FuzzySuggestModal {}
  class Setting {}
  class Notice {}
  class TFolder {}
  const obsidian = { ItemView, Plugin, PluginSettingTab, FuzzySuggestModal, Scope, Setting, Notice, TFolder, Platform: { isMacOS: true, isIosApp: false }, getLanguage: () => language };
  const module = { exports: {} };
  const context = { module, exports: module.exports, require: name => {
    assert.equal(name, 'obsidian', `unexpected runtime require: ${name}`);
    return obsidian;
  } };
  vm.runInNewContext(code, context);
  return { Plugin: module.exports.default, registered };
}

test('Obsidian package ships the three installable files with a valid manifest', async () => {
  const manifest = JSON.parse(await readFile(dist + 'manifest.json', 'utf8'));
  assert.deepEqual(manifest, JSON.parse(await readFile(source + 'manifest.json', 'utf8')));
  assert.equal(manifest.id, 'typefeel');
  assert.ok(!/obsidian/i.test(manifest.id), 'Obsidian rejects plugin ids that contain "obsidian"');
  assert.match(manifest.version, /^\d+\.\d+\.\d+$/);
  assert.equal(manifest.minAppVersion, '1.8.7', 'getLanguage() requires Obsidian 1.8.7');
  assert.equal(manifest.isDesktopOnly, false);
  const css = await readFile(dist + 'styles.css', 'utf8');
  assert.ok(css.endsWith(obsidianStyles(practiceCSS + gameCSS)));
  assert.ok(!css.includes('!important'), 'no !important in styles.css');
  assert.ok(!css.includes(':has('), 'no :has() in styles.css');
  assert.ok(!css.includes('ui-monospace'), 'no ui-monospace in styles.css');
  assert.ok(!css.includes('text-decoration-thickness'), 'no text-decoration-thickness in styles.css');
  const js = await readFile(dist + 'main.js', 'utf8');
  assert.ok(!/createElement\s*\(\s*['"]script['"]\s*\)/.test(js), 'no createElement("script") in main.js');
});

test('Obsidian release files agree with the manifest', async () => {
  const manifest = JSON.parse(await readFile(source + 'manifest.json', 'utf8'));
  const versions = JSON.parse(await readFile(source + 'versions.json', 'utf8'));
  assert.equal(versions[manifest.version], manifest.minAppVersion, 'versions.json maps each release to its minimum app version');
  for (const file of ['README.md', 'README.zh-CN.md']) {
    const readme = await readFile(source + file, 'utf8');
    assert.match(readme, /community\.obsidian\.md\/plugins\/typefeel/, `${file} links the community plugin listing`);
    assert.match(readme, /github\.com\/yishan\/typefeel\)/, `${file} links the source repository`);
    assert.ok(readme.includes(manifest.minAppVersion), `${file} states the minimum Obsidian version`);
  }
  const pkg = JSON.parse(await readFile(fileURLToPath(new URL('../package.json', import.meta.url)), 'utf8'));
  assert.equal(pkg.scripts['export:obsidian'], 'node scripts/export-obsidian.mjs');
});

test('loading the Obsidian plugin evaluates only the shell and registers a view, ribbon and commands', async () => {
  const code = await readFile(dist + 'main.js', 'utf8');
  // No window or document here: the React app must not run until a view opens.
  const { Plugin, registered } = loadPlugin(code, 'zh-TW', { folders: ['/Notes/', 'Notes', 7] });
  const plugin = new Plugin();
  await plugin.onload();
  assert.deepEqual(registered.views.map(view => view.type), [platform.VIEW_TYPE]);
  assert.deepEqual(registered.commands.map(command => command.id), ['open-practice', 'open-game', 'practice-selection']);
  assert.ok(registered.commands.every(command => !command.hotkeys), 'community plugins must not set default hotkeys');
  assert.deepEqual(registered.commands.map(command => command.name),
    [platform.commandNames.zh.practice, platform.commandNames.zh.game, platform.commandNames.zh.selection]);
  assert.equal(typeof registered.commands[2].editorCallback, 'function', 'selection practice needs an editor');
  assert.deepEqual(registered.events, ['workspace:editor-menu', 'vault:rename', 'vault:delete']);
  assert.equal(registered.settingTabs.length, 1);
  assert.deepEqual({ ...plugin.settings, folders: [...plugin.settings.folders] }, { version: 1, folders: ['Notes'] });
  assert.deepEqual(registered.ribbons.map(ribbon => [ribbon.icon, ribbon.title]), [['keyboard', platform.commandNames.zh.ribbon]]);
  const view = registered.views[0].create({ app: {} });
  assert.equal(view.getViewType(), platform.VIEW_TYPE);
  assert.equal(view.getDisplayText(), '字感');
  assert.deepEqual({ ...view.getState() }, { mode: 'practice' });
});

// A minimal element tree: the game root, a focused element and an optional dialog.
function gameTree(status, { focused = 'input', dialog = false } = {}) {
  const input = { closest: selector => selector === 'dialog[open]' && dialog ? {} : null };
  const outside = { closest: () => null };
  const root = { dataset: { status }, contains: node => node === input };
  return { root, active: focused === 'input' ? input : outside };
}

test('the view scope keeps Cmd/Ctrl+P from the command palette only while a focused game runs', async () => {
  const mod = { key: 'p', code: 'KeyP', metaKey: true, ctrlKey: false, altKey: false, shiftKey: false };
  for (const status of ['running', 'countdown']) {
    const { root, active } = gameTree(status);
    assert.equal(platform.reservesGamePause(mod, root, active), true, status);
    assert.equal(platform.reservesGamePause({ ...mod, metaKey: false, ctrlKey: true }, root, active), true, `${status} Ctrl+P`);
  }
  for (const status of ['ready', 'paused', 'ended']) {
    const { root, active } = gameTree(status);
    assert.equal(platform.reservesGamePause(mod, root, active), false, `${status} leaves the palette available`);
  }
  const running = gameTree('running');
  assert.equal(platform.reservesGamePause(mod, null, running.active), false, 'practice mode has no game root');
  assert.equal(platform.reservesGamePause(mod, running.root, gameTree('running', { focused: 'outside' }).active), false, 'focus outside the game');
  assert.equal(platform.reservesGamePause(mod, running.root, gameTree('running', { dialog: true }).active), false, 'settings dialog open');
  assert.equal(platform.reservesGamePause({ ...mod, isComposing: true }, running.root, running.active), false, 'IME composition');
  assert.equal(platform.reservesGamePause({ ...mod, keyCode: 229 }, running.root, running.active), false, 'IME process key');
  for (const extra of [{ shiftKey: true }, { altKey: true }, { ctrlKey: true }, { metaKey: false }, { key: 'o', code: 'KeyO' }]) {
    assert.equal(platform.reservesGamePause({ ...mod, ...extra }, running.root, running.active), false, JSON.stringify(extra));
  }

  // Through the built view: a running game blocks the parent (palette) scope;
  // other keys and other states fall through to it.
  const { Plugin, registered } = loadPlugin(await readFile(dist + 'main.js', 'utf8'), 'en');
  await new Plugin().onload();
  const appScope = { handleKey: () => 'palette' };
  const view = registered.views[0].create({ app: { scope: appScope } });
  let tree = gameTree('running');
  view.contentEl = { querySelector: selector => selector === '.tf-game-root' ? { ...tree.root, ownerDocument: { activeElement: tree.active } } : null };
  assert.equal(view.scope.handleKey(mod, {}), false);
  assert.equal(view.scope.handleKey({ ...mod, key: 'o', code: 'KeyO' }, {}), 'palette');
  tree = gameTree('paused');
  assert.equal(view.scope.handleKey(mod, {}), 'palette');
});

test('Obsidian interface languages map to Chinese or English', () => {
  for (const id of ['zh', 'zh-TW', 'ZH']) assert.equal(platform.interfaceLanguage(id), 'zh');
  for (const id of ['en', 'ja', 'de', '', undefined]) assert.equal(platform.interfaceLanguage(id), 'en');
  const locale = platform.createObsidianLocale('zh-TW');
  assert.equal(locale.getLocale().active, 'zh');
  assert.equal(typeof locale.subscribe(() => {}), 'function');
});

test('Obsidian storage keys are separate from the website and DSH', () => {
  const practice = platform.practiceOptions({});
  const game = platform.gameOptions({});
  assert.equal(practice.storagePrefix, 'typefeel.obsidian');
  assert.equal(practice.fullShortcuts, false, 'practice keeps the web shortcut set: Escape only');
  assert.equal(game.recordsKey, 'typefeel.obsidian.game.records.v1');
  assert.deepEqual(game.audioKeys, { effects: 'typefeel.obsidian.game.audio.v1', keyboard: 'typefeel.obsidian.sound.v1' });
  assert.equal(game.layout, 'container');
  assert.equal(platform.normalizeMode('game'), 'game');
  assert.equal(platform.normalizeMode('other'), 'practice');
});

test('DSH and Obsidian share the pane layout', () => {
  assert.ok(hostTheme.endsWith(containedLayout('dsh')));
  assert.ok(obsidianTheme.endsWith(containedLayout('obsidian')));
});

test('no other build pulls in Obsidian adapter code', async () => {
  const graphs = JSON.parse(await readFile(fileURLToPath(new URL('../dist/build-inputs.json', import.meta.url)), 'utf8'));
  for (const [target, inputs] of Object.entries(graphs)) {
    if (target !== 'obsidian') assert.ok(!inputs.some(path => path.includes('packages/obsidian-plugin/')), target);
  }
  assert.ok(!graphs.obsidian.some(path => /packages\/dsh-plugin\/|apps\/web\//.test(path)));
});

test('Obsidian styles scope every shared rule to the view host without touching keyframes', () => {
  const css = scopeCSS(`/* note */ .a, .b:is(.c, .d) { color: red; }
@media (max-width: 600px) { .a { color: blue; } }
@keyframes spin { from { opacity: 0; } to { opacity: 1; } }`, '.h');
  assert.equal(css, `.h .a, .h .b:is(.c, .d) { color: red; }
@media (max-width: 600px) {
.h .a { color: blue; }
}
@keyframes spin { from { opacity: 0; } to { opacity: 1; } }
`);
  assert.throws(() => scopeCSS('@font-face { font-family: x; }', '.h'), /Unsupported at-rule/);
  const shipped = obsidianStyles(practiceCSS + gameCSS);
  const selectors = shipped.replace(/@keyframes[^{]*\{(?:[^{}]*\{[^{}]*\})*[^{}]*\}/g, '').match(/[^{}]+(?=\{)/g)
    .map(selector => selector.trim()).filter(selector => selector && !selector.startsWith('@'));
  const unscoped = selectors.filter(selector => !selector.split(/,\s*(?![^()]*\))/).every(part => part.startsWith('.typefeel-host')));
  assert.deepEqual(unscoped, ['.workspace-leaf-content[data-type="typefeel"] > .view-content']);
});

test('exported Obsidian package.json syncs all six dependency versions from root package.json', async () => {
  const rootPkg = JSON.parse(await readFile(resolve(repoRoot, 'package.json'), 'utf8'));
  const manifest = JSON.parse(await readFile(source + 'manifest.json', 'utf8'));
  const exported = createExportPackageJson(rootPkg, manifest);
  assert.equal(exported.scripts.build, 'node build.mjs');
  assert.equal(exported.dependencies.react, rootPkg.devDependencies.react);
  assert.equal(exported.dependencies['react-dom'], rootPkg.devDependencies['react-dom']);
  assert.equal(exported.devDependencies.esbuild, rootPkg.devDependencies.esbuild);
  assert.equal(exported.devDependencies['mdast-util-from-markdown'], rootPkg.devDependencies['mdast-util-from-markdown']);
  assert.equal(exported.devDependencies['pinyin-pro'], rootPkg.devDependencies['pinyin-pro']);
  assert.equal(exported.devDependencies['to-jyutping'], rootPkg.devDependencies['to-jyutping']);

  const bumped = {
    ...rootPkg,
    devDependencies: { ...rootPkg.devDependencies, esbuild: '9.9.9', react: '20.0.0' },
  };
  const updated = createExportPackageJson(bumped, manifest);
  assert.equal(updated.devDependencies.esbuild, '9.9.9');
  assert.equal(updated.dependencies.react, '20.0.0');

  for (const name of ['react', 'react-dom', 'esbuild', 'mdast-util-from-markdown', 'pinyin-pro', 'to-jyutping']) {
    const devDependencies = { ...rootPkg.devDependencies };
    delete devDependencies[name];
    assert.throws(
      () => createExportPackageJson({ ...rootPkg, devDependencies }, manifest),
      new RegExp(name),
      `missing ${name} must throw`,
    );
  }
});

test('shared Obsidian build module enforces browser options and code safety checks', () => {
  const options = createBrowserOptions(repoRoot);
  assert.equal(options.charset, 'utf8');
  assert.equal(options.legalComments, 'inline');

  assert.throws(() => sanitizeObsidianCode('const r = /(?<=a)b/;'), /lookbehind/);
  assert.throws(() => sanitizeObsidianCode('const r = /(?<!a)b/;'), /lookbehind/);
  assert.equal(
    sanitizeObsidianCode('document.createElement("script");el.innerHTML="<script></script>";'),
    'document.createElement("template");el.innerHTML="<template></template>";',
  );
  assert.throws(
    () => sanitizeObsidianCode('document.createElement( "script" );'),
    /createElement\("script"\)/,
  );
});

test('standalone Obsidian export builds main.js and styles.css identically to dist/obsidian-plugin', async () => {
  const staging = await mkdtemp(join(tmpdir(), 'typefeel-obsidian-export-'));
  try {
    await stageObsidianExport({ destination: staging, revision: 'test-revision' });

    const [sharedModule, exportedBuildScript] = await Promise.all([
      readFile(resolve(repoRoot, 'scripts/build-obsidian.mjs'), 'utf8'),
      readFile(resolve(staging, 'build.mjs'), 'utf8'),
    ]);
    assert.equal(exportedBuildScript, sharedModule, 'exported build.mjs must be copied verbatim');

    const rootPkg = JSON.parse(await readFile(resolve(repoRoot, 'package.json'), 'utf8'));
    const exportedPkg = JSON.parse(await readFile(resolve(staging, 'package.json'), 'utf8'));
    assert.equal(exportedPkg.scripts.build, 'node build.mjs');
    for (const name of ['react', 'react-dom']) {
      assert.equal(exportedPkg.dependencies[name], rootPkg.devDependencies[name]);
    }
    for (const name of ['esbuild', 'mdast-util-from-markdown', 'pinyin-pro', 'to-jyutping']) {
      assert.equal(exportedPkg.devDependencies[name], rootPkg.devDependencies[name]);
    }

    for (const forbidden of ['scripts/check-corpus.mjs', 'packages/dsh-plugin', 'apps/web']) {
      await assert.rejects(access(resolve(staging, forbidden)), { code: 'ENOENT' }, `${forbidden} must not be exported`);
    }

    await rm(resolve(staging, 'main.js'));
    await rm(resolve(staging, 'styles.css'));
    await symlink(resolve(repoRoot, 'node_modules'), resolve(staging, 'node_modules'), 'dir');

    const { stdout } = await execFileAsync(process.execPath, ['build.mjs'], { cwd: staging });
    assert.match(stdout, /Built main\.js and styles\.css/);

    const [distJs, distCss, standaloneJs, standaloneCss] = await Promise.all([
      readFile(resolve(dist, 'main.js'), 'utf8'),
      readFile(resolve(dist, 'styles.css'), 'utf8'),
      readFile(resolve(staging, 'main.js'), 'utf8'),
      readFile(resolve(staging, 'styles.css'), 'utf8'),
    ]);
    assert.equal(standaloneJs, distJs, 'standalone build.mjs must produce identical main.js');
    assert.equal(standaloneCss, distCss, 'standalone build.mjs must produce identical styles.css');
    assert.ok(!/\(\?<[=!]/.test(standaloneJs), 'standalone main.js must not contain regex lookbehind');
    assert.ok(!/createElement\s*\(\s*['"]script['"]\s*\)/.test(standaloneJs), 'standalone main.js must not contain createElement("script")');
  } finally {
    await rm(staging, { recursive: true, force: true });
  }
});
