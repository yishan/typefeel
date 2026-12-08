import * as React from 'react';
import { createRoot } from 'react-dom/client';
import { Analytics } from '@vercel/analytics/react';
import { createPractice } from '../../../packages/practice/src/create-practice.js';
import { createCorpusStore, syncCorpus } from '../../../packages/practice/src/corpus-sync.js';
import { createLocale, initialLanguage, initialTheme } from './preferences.js';
import { createWebPlatform } from './platform.js';
import { createModeNavigation } from '../../../packages/practice/src/mode-navigation.js';
import './web.css';

const h = React.createElement;
const GUIDE_URL = typeof location !== 'undefined' && /^web\.typefeel\.app$/i.test(location.hostname)
  ? 'https://typefeel.app' : '/guide';
let storage;
try { storage = window.localStorage; } catch { storage = { getItem: () => null, setItem() { throw new Error('Storage unavailable'); } }; }
const corpusStore = createCorpusStore({ storage });

if (typeof window !== 'undefined') {
  const runSilentSync = () => {
    syncCorpus({ store: corpusStore, minIntervalMs: 3600000 }).catch(() => {});
  };
  if ('requestIdleCallback' in window) {
    window.requestIdleCallback(runSilentSync, { timeout: 10000 });
  } else {
    setTimeout(runSilentSync, 3000);
  }
}

const locale = createLocale(initialLanguage(storage, navigator.languages || [navigator.language]));
const media = window.matchMedia('(prefers-color-scheme: dark)');
let theme = initialTheme(storage);

function applyTheme() {
  const resolved = theme === 'system' ? media.matches ? 'dark' : 'light' : theme;
  document.documentElement.dataset.theme = resolved;
  document.querySelector('meta[name="theme-color"]').content = resolved === 'dark' ? '#18191b' : '#fafafa';
}
function applyLanguage() {
  const language = locale.getLocale().active;
  document.documentElement.lang = language === 'zh' ? 'zh-CN' : 'en';
  document.title = language === 'zh' ? '字感 · Type Feel' : 'Type Feel · 字感';
}
media.addEventListener('change', applyTheme);
locale.subscribe(applyLanguage);
applyTheme(); applyLanguage();

function WebSettings({ language }) {
  const [selectedTheme, setSelectedTheme] = React.useState(theme);
  const [saveError, setSaveError] = React.useState(false);
  const [corpusMeta, setCorpusMeta] = React.useState(() => corpusStore.getMetadata());
  const [syncing, setSyncing] = React.useState(false);
  const [syncMessage, setSyncMessage] = React.useState('');
  const zh = language === 'zh';

  React.useEffect(() => {
    return corpusStore.subscribe(() => {
      setCorpusMeta(corpusStore.getMetadata());
    });
  }, []);

  const selectedSource = corpusMeta.mode === 'offline' ? 'offline' : (corpusMeta.feedId || 'default');
  const feedOptions = [
    { value: 'default', label: zh ? '云端默认语料' : 'Cloud default' },
    ...(Array.isArray(corpusMeta.availableFeeds)
      ? corpusMeta.availableFeeds.filter(f => f && f.id && f.id !== 'default').map(f => ({ value: f.id, label: f.name || f.id }))
      : []),
    { value: 'offline', label: zh ? '仅离线内置' : 'Offline built-in' },
  ];

  async function runSync(targetFeed) {
    if (syncing) return;
    setSyncing(true);
    setSyncMessage(zh ? '正在检查…' : 'Checking…');
    try {
      const res = await syncCorpus({ store: corpusStore, feed: targetFeed, force: true });
      if (res.updated) {
        setSyncMessage(zh ? `已更新至第 ${res.revision} 版（${res.count} 篇）` : `Updated to rev ${res.revision} (${res.count} passages)`);
      } else if (res.success) {
        setSyncMessage(zh ? '已是最新版本' : 'Already up to date');
      } else {
        setSyncMessage(zh ? '检查未成功，已使用本地缓存' : 'Check failed, using local cache');
      }
    } catch {
      setSyncMessage(zh ? '网络连接异常' : 'Network error');
    } finally {
      setSyncing(false);
    }
  }

  function handleCheckUpdate() {
    if (syncing || corpusMeta.mode === 'offline') return;
    return runSync(corpusMeta.feedId || 'default');
  }

  function handleFeedChange(event) {
    const next = event.currentTarget.value;
    if (next === 'offline') {
      corpusStore.setFeed('offline');
      setSyncMessage(zh ? '已切换为离线内置语料' : 'Using offline built-in corpus');
      return;
    }
    corpusStore.setFeed(next);
    return runSync(next);
  }

  function save(key, value) {
    try { storage.setItem(key, value); setSaveError(false); } catch { setSaveError(true); }
  }
  const chevron = h('svg', { className: 'tp-select-chevron', viewBox: '0 0 12 12', fill: 'none', stroke: 'currentColor', strokeWidth: 1.5, 'aria-hidden': true }, h('path', { d: 'M3 4.5 6 7.5 9 4.5' }));
  return h(React.Fragment, null,
    h('section', { className: 'tp-settings-section', 'aria-labelledby': 'tf-interface-title' },
      h('h3', { id: 'tf-interface-title' }, zh ? '界面' : 'Interface'),
      h('div', { className: 'tp-sound-body tf-interface-controls' },
        h('label', { className: 'tp-sound-field' }, h('span', null, zh ? '语言' : 'Language'),
          h('span', { className: 'tp-select' }, h('select', { value: language, 'aria-label': zh ? '界面语言' : 'Interface language', onChange: event => {
            const next = event.currentTarget.value; save('typefeel.language', next); locale.setLanguage(next);
          } }, h('option', { value: 'zh' }, '简体中文'), h('option', { value: 'en' }, 'English')), chevron)),
        h('label', { className: 'tp-sound-field' }, h('span', null, zh ? '外观' : 'Appearance'),
          h('span', { className: 'tp-select' }, h('select', { value: selectedTheme, 'aria-label': zh ? '外观' : 'Appearance', onChange: event => {
            theme = event.currentTarget.value; setSelectedTheme(theme); save('typefeel.theme', theme); applyTheme();
          } }, ...[['system', zh ? '跟随系统' : 'System'], ['light', zh ? '浅色' : 'Light'], ['dark', zh ? '深色' : 'Dark']].map(([value, label]) => h('option', { key: value, value }, label))), chevron)),
        saveError ? h('p', { className: 'tp-save-error', role: 'status' }, zh ? '设置已应用，但未能保存到浏览器。' : 'Settings applied, but could not be saved in this browser.') : null)),
    h('section', { className: 'tp-settings-section', 'aria-labelledby': 'tf-corpus-title' },
      h('h3', { id: 'tf-corpus-title' }, zh ? '语料' : 'Corpus'),
      h('div', { className: 'tp-sound-body tf-interface-controls' },
        h('label', { className: 'tp-sound-field' }, h('span', null, zh ? '语料源' : 'Corpus source'),
          h('span', { className: 'tp-select' }, h('select', { value: selectedSource, 'aria-label': zh ? '语料源' : 'Corpus source', disabled: syncing, onChange: handleFeedChange },
            ...feedOptions.map(opt => h('option', { key: opt.value, value: opt.value }, opt.label))), chevron)),
        h('div', { className: 'tp-sound-field' },
          h('span', null, zh ? '语料状态' : 'Corpus status'),
          h('span', { className: 'tp-corpus-meta' },
            corpusMeta.isDynamic
              ? (zh ? `云端第 ${corpusMeta.revision} 版（${corpusMeta.count} 篇）` : `Cloud rev ${corpusMeta.revision} (${corpusMeta.count} passages)`)
              : (zh ? `离线内置（${corpusMeta.count} 篇）` : `Offline bundled (${corpusMeta.count} passages)`))),
        h('div', { className: 'tf-sync-action' },
          h('button', {
            type: 'button',
            className: 'tp-btn tp-sync-btn',
            disabled: syncing || corpusMeta.mode === 'offline',
            onClick: handleCheckUpdate,
          }, syncing ? (zh ? '检查中…' : 'Checking…') : (zh ? '检查更新' : 'Check for updates')),
          syncMessage ? h('span', { className: 'tp-sync-msg', role: 'status' }, syncMessage) : null))),
    h('section', { className: 'tp-settings-section', 'aria-labelledby': 'tf-guide-title' },
      h('h3', { id: 'tf-guide-title' }, zh ? '使用指南' : 'Getting started'),
      h('div', { className: 'tp-sound-body tf-interface-controls' },
        h('p', { className: 'tp-corpus-meta tf-guide-note' },
          zh ? '了解网页版、DSH 插件与 Obsidian 插件三种使用方式。' : 'Explore the Web App, DSH Plugin, and Obsidian Plugin.'),
        h('div', { className: 'tf-sync-action' },
          h('a', { className: 'tp-btn tp-sync-btn tf-guide-link', href: GUIDE_URL },
            zh ? '打开使用指南' : 'Open guide')))));
}

const { Context: ModeContext, Navigation: ModeSwitch } = createModeNavigation(React);

const webPlatform = { ...createWebPlatform(locale, WebSettings, corpusStore), Navigation: ModeSwitch };
const { TypingPage, CSS } = createPractice(React, webPlatform);
const style = document.createElement('style');
style.dataset.typefeelStyle = '';
style.textContent = CSS;
document.head.appendChild(style);
const GamePage = React.lazy(async () => {
  const game = await import('../../../packages/practice/src/game/create-game.js');
  const gameStyle = document.createElement('style');
  gameStyle.dataset.typefeelGameStyle = '';
  gameStyle.textContent = game.CSS;
  document.head.appendChild(gameStyle);
  return { default: game.createGamePage(React) };
});

const ONBOARDING_DISMISSED_KEY = 'typefeel.onboarding.dismissed';

function OnboardingPill({ language }) {
  const [dismissed, setDismissed] = React.useState(() => {
    try { return storage.getItem(ONBOARDING_DISMISSED_KEY) === '1'; } catch { return false; }
  });
  if (dismissed) return null;
  const zh = language === 'zh';
  function dismiss() {
    setDismissed(true);
    try { storage.setItem(ONBOARDING_DISMISSED_KEY, '1'); } catch { /* ignore */ }
  }
  return h('aside', { className: 'tf-onboarding-pill', 'aria-label': zh ? '使用指南入口' : 'Onboarding guide' },
    h('a', { className: 'tf-onboarding-link', href: GUIDE_URL },
      zh ? '首次使用？了解网页版 · DSH · Obsidian 指南' : 'New here? Explore Web · DSH · Obsidian guide'),
    h('button', {
      type: 'button',
      className: 'tf-onboarding-close',
      'aria-label': zh ? '关闭提示' : 'Dismiss',
      onClick: dismiss,
    }, '×'));
}

function App() {
  const [mode, updateMode] = React.useState(() => location.hash === '#game' ? 'game' : 'practice');
  function setMode(id) {
    history.replaceState(null, '', id === 'game' ? '#game' : location.pathname + location.search);
    updateMode(id);
  }
  const [language, setLanguage] = React.useState(locale.getLocale().active);
  React.useEffect(() => locale.subscribe(() => setLanguage(locale.getLocale().active)), []);
  return h(ModeContext.Provider, { value: { mode, setMode, language } },
    h(React.Suspense, { fallback: h('p', { className: 'tf-loading', role: 'status' }, language === 'zh' ? '正在加载…' : 'Loading…') },
      mode === 'game' ? h(GamePage, { language, storage, Navigation: ModeSwitch, Settings: WebSettings, loadAudio: webPlatform.loadAudio }) : h(TypingPage)),
    h(OnboardingPill, { language }));
}
createRoot(document.getElementById('app')).render(h(React.Fragment, null, h(App), h(Analytics)));
