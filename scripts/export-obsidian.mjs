import { realpathSync } from 'node:fs';
import { cp, mkdir, readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { prepareRelease, root } from './release.mjs';

function requireVersion(rootPkg, name) {
  const version = rootPkg.devDependencies?.[name] ?? rootPkg.dependencies?.[name];
  if (!version) throw new Error(`Missing required package version in root package.json: ${name}`);
  return version;
}

export function createExportPackageJson(rootPkg, manifest) {
  return {
    name: 'typefeel',
    version: manifest.version,
    description: manifest.description,
    type: 'module',
    main: 'main.js',
    scripts: {
      build: 'node build.mjs',
    },
    keywords: [
      'obsidian',
      'typing',
      'practice',
      'ime',
      'chinese',
      'cantonese',
    ],
    author: manifest.author,
    license: 'MIT',
    dependencies: {
      react: requireVersion(rootPkg, 'react'),
      'react-dom': requireVersion(rootPkg, 'react-dom'),
    },
    devDependencies: {
      esbuild: requireVersion(rootPkg, 'esbuild'),
      'mdast-util-from-markdown': requireVersion(rootPkg, 'mdast-util-from-markdown'),
      'pinyin-pro': requireVersion(rootPkg, 'pinyin-pro'),
      'to-jyutping': requireVersion(rootPkg, 'to-jyutping'),
    },
  };
}

// Stages the yishan/typefeel-obsidian repository layout: the installable files,
// README, licenses, versions.json, SOURCE.json, plus the full source tree,
// build.mjs and package.json for open-source verification. Nothing is pushed.
export async function stageObsidianExport({ destination, revision }) {
  const source = resolve(root, 'dist/obsidian-plugin');
  const pluginRoot = resolve(root, 'packages/obsidian-plugin');
  const manifest = JSON.parse(await readFile(resolve(source, 'manifest.json'), 'utf8'));
  const versions = JSON.parse(await readFile(resolve(pluginRoot, 'versions.json'), 'utf8'));
  if (versions[manifest.version] !== manifest.minAppVersion) throw new Error(`versions.json must map ${manifest.version} to ${manifest.minAppVersion}`);
  const rootPkg = JSON.parse(await readFile(resolve(root, 'package.json'), 'utf8'));

  await mkdir(destination, { recursive: true });
  await cp(source, destination, { recursive: true });
  for (const file of ['README.md', 'README.zh-CN.md', 'versions.json']) await cp(resolve(pluginRoot, file), resolve(destination, file));

  // Include source files required to build main.js and styles.css
  await mkdir(resolve(destination, 'packages/obsidian-plugin/src'), { recursive: true });
  await cp(resolve(pluginRoot, 'src'), resolve(destination, 'packages/obsidian-plugin/src'), { recursive: true });
  await cp(resolve(pluginRoot, 'icon.svg'), resolve(destination, 'packages/obsidian-plugin/icon.svg'));
  await mkdir(resolve(destination, 'packages/practice/src'), { recursive: true });
  await cp(resolve(root, 'packages/practice/src'), resolve(destination, 'packages/practice/src'), { recursive: true });
  await mkdir(resolve(destination, 'data'), { recursive: true });
  await cp(resolve(root, 'data/passages.json'), resolve(destination, 'data/passages.json'));
  await cp(resolve(root, 'data/game-words.json'), resolve(destination, 'data/game-words.json'));
  await mkdir(resolve(destination, 'assets/audio/kbsim'), { recursive: true });
  await cp(resolve(root, 'assets/audio/kbsim'), resolve(destination, 'assets/audio/kbsim'), { recursive: true });

  // .gitignore
  await writeFile(resolve(destination, '.gitignore'), 'node_modules/\n.DS_Store\n');

  // Standalone build.mjs copied verbatim from the shared build module
  await cp(resolve(root, 'scripts/build-obsidian.mjs'), resolve(destination, 'build.mjs'));

  // package.json for distribution repository
  const pkg = createExportPackageJson(rootPkg, manifest);
  await writeFile(resolve(destination, 'package.json'), JSON.stringify(pkg, null, 2) + '\n');

  await writeFile(resolve(destination, 'SOURCE.json'), JSON.stringify({
    repository: 'https://github.com/yishan/typefeel', revision, plugin: manifest.id, version: manifest.version,
  }, null, 2) + '\n');
  return { manifest, pkg };
}

function isMainModule(metaUrl) {
  if (!process.argv[1]) return false;
  try {
    return realpathSync(resolve(process.argv[1])) === realpathSync(fileURLToPath(metaUrl));
  } catch {
    return false;
  }
}

if (isMainModule(import.meta.url)) {
  const { destination, revision } = await prepareRelease(process.argv[2]);
  const { manifest } = await stageObsidianExport({ destination, revision });
  console.log(`Exported Obsidian plugin ${manifest.id}@${manifest.version} from ${revision} to ${destination}`);
  console.log('Review before updating yishan/typefeel-obsidian or creating a GitHub release.');
}
