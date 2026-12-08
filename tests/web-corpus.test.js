import assert from 'node:assert/strict';
import test from 'node:test';
import { createWebPlatform } from '../apps/web/src/platform.js';
import { createPractice } from '../packages/practice/src/create-practice.js';
import { createCorpusStore, syncCorpus } from '../packages/practice/src/corpus-sync.js';
import { createLocale } from '../apps/web/src/preferences.js';

function createMockStorage(initial = {}) {
  const map = new Map(Object.entries(initial));
  return {
    getItem(k) { return map.has(k) ? map.get(k) : null; },
    setItem(k, v) { map.set(k, String(v)); },
    removeItem(k) { map.delete(k); },
  };
}

test('createWebPlatform attaches corpusStore and createPractice uses dynamic pool', () => {
  const React = {
    createElement: () => ({}),
    useState: init => [typeof init === 'function' ? init() : init, () => {}],
    useEffect: () => {},
    useLayoutEffect: () => {},
    useRef: val => ({ current: val }),
    useCallback: fn => fn,
    memo: Component => Component,
  };

  const storage = createMockStorage();
  const corpusStore = createCorpusStore({ storage });
  const platform = createWebPlatform(createLocale('zh'), () => null, corpusStore);
  assert.equal(platform.corpusStore, corpusStore);

  // Initial pool is fallback built-in
  assert.equal(platform.corpusStore.getEntries().length, 288);

  // Save a custom dynamic passage
  const customPassage = {
    id: 'zh-custom-01',
    language: 'zh',
    topic: 'travel',
    family: 'zh-custom-01',
    length: 'short',
    text: '清晨的车站比平时清静许多。站台的提示牌显示下一班车还有十分钟发车，我们在避雨棚下等候。朋友拿手机核对线路，我则提前翻出车票。车驶入站台时，我们挑了靠窗的两个座位坐下，看着小镇在晨光里渐渐苏醒。'
  };
  corpusStore.save({
    version: 2,
    revision: 5,
    entries: [customPassage]
  });

  assert.equal(platform.corpusStore.getEntries().length, 1);
  assert.equal(platform.corpusStore.getEntries()[0].id, 'zh-custom-01');

  // Mount practice engine with this platform
  const { TypingPage } = createPractice(React, platform);
  assert.ok(TypingPage);
});

test('syncCorpus respects minIntervalMs throttling unless forced', async () => {
  const storage = createMockStorage();
  const store = createCorpusStore({ storage });

  let fetchCalls = 0;
  const mockFetch = async (url) => {
    fetchCalls++;
    if (url.includes('/manifest')) {
      return {
        status: 200,
        ok: true,
        headers: { get: () => 'w/1' },
        json: async () => ({
          feeds: { default: { version: 2, revision: 1, etag: 'w/1' } }
        })
      };
    }
    return {
      status: 200,
      ok: true,
      headers: { get: () => 'w/1' },
      json: async () => ({
        version: 2,
        revision: 1,
        entries: [
          {
            id: 'zh-custom-01',
            language: 'zh',
            topic: 'travel',
            family: 'zh-custom-01',
            length: 'short',
            text: '清晨的车站比平时清静许多。站台的提示牌显示下一班车还有十分钟发车，我们在避雨棚下等候。朋友拿手机核对线路，我则提前翻出车票。车驶入站台时，我们挑了靠窗的两个座位坐下，看着小镇在晨光里渐渐苏醒。'
          }
        ]
      })
    };
  };

  // First sync
  const res1 = await syncCorpus({ endpoint: 'https://test/v1', store, fetch: mockFetch, minIntervalMs: 3600000 });
  assert.equal(res1.success, true);
  assert.equal(res1.updated, true);
  assert.equal(fetchCalls, 2); // manifest + bundle

  // Second sync within interval without force -> skipped
  const res2 = await syncCorpus({ endpoint: 'https://test/v1', store, fetch: mockFetch, minIntervalMs: 3600000 });
  assert.equal(res2.reason, 'recently_checked');
  assert.equal(fetchCalls, 2); // No new network call

  // Third sync with force: true -> bypasses interval
  await syncCorpus({ endpoint: 'https://test/v1', store, fetch: mockFetch, force: true, minIntervalMs: 3600000 });
  assert.equal(fetchCalls > 2, true);
});

test('createPractice refreshes idle built-in session when corpusStore updates without interrupting active typing', () => {
  const storage = createMockStorage();
  const corpusStore = createCorpusStore({ storage });

  const hooks = [];
  let cursor = 0;
  let dirty = false;
  const pendingEffects = [];

  const React = {
    createElement: (type, props, ...children) => ({ type, props: props || {}, children }),
    memo: Component => Component,
    useState(initial) {
      const idx = cursor++;
      if (!(idx in hooks)) hooks[idx] = typeof initial === 'function' ? initial() : initial;
      return [hooks[idx], update => {
        const next = typeof update === 'function' ? update(hooks[idx]) : update;
        if (!Object.is(next, hooks[idx])) dirty = true;
        hooks[idx] = next;
      }];
    },
    useRef(initial) {
      const idx = cursor++;
      return (hooks[idx] ??= { current: initial });
    },
    useEffect(effect, deps) {
      const idx = cursor++;
      const prev = hooks[idx];
      if (prev && deps?.every((v, i) => Object.is(v, prev.deps[i]))) return;
      pendingEffects.push(() => {
        prev?.dispose?.();
        hooks[idx] = { deps, dispose: effect() };
      });
    },
  };
  React.useLayoutEffect = React.useEffect;

  const prevWindow = globalThis.window;
  const prevDocument = globalThis.document;
  globalThis.window = {
    localStorage: storage,
    navigator: { platform: 'MacIntel' },
    addEventListener: () => {},
    removeEventListener: () => {},
    setInterval: () => 1,
    clearInterval: () => {},
    setTimeout,
    clearTimeout,
  };
  globalThis.document = {
    hidden: false,
    addEventListener: () => {},
    removeEventListener: () => {},
  };

  try {
    const platform = createWebPlatform(createLocale('en'), () => null, corpusStore);
    const { TypingPage } = createPractice(React, platform);

    const render = () => {
      let tree;
      do {
        dirty = false;
        cursor = 0;
        tree = TypingPage();
        while (pendingEffects.length) pendingEffects.shift()();
      } while (dirty);
      return tree;
    };

    const findTextarea = node => {
      if (!node || typeof node !== 'object') return null;
      if (Array.isArray(node)) {
        for (const item of node) {
          const hit = findTextarea(item);
          if (hit) return hit;
        }
        return null;
      }
      if (node.type === 'textarea') return node;
      return findTextarea(node.children);
    };

    const findBoardText = node => {
      if (!node || typeof node !== 'object') return '';
      if (Array.isArray(node)) {
        for (const item of node) {
          const hit = findBoardText(item);
          if (hit) return hit;
        }
        return '';
      }
      if (node.type?.name === 'TextBoard' && typeof node.props?.text === 'string') {
        return node.props.text;
      }
      return findBoardText(node.children);
    };

    let tree = render();
    const initialText = findBoardText(tree);
    assert.ok(initialText.length > 0);
    assert.ok(!initialText.startsWith('UNIQUE_DYNAMIC_CORPUS_TEXT'));

    // Partial dynamic bundle missing 'en' safely falls back to built-in 'en' corpus without blanking the board
    corpusStore.save({
      version: 2,
      revision: 8,
      entries: [{
        id: 'zh-partial-01',
        language: 'zh',
        topic: 'work',
        family: 'zh-partial-01',
        length: 'short',
        text: '清晨的办公室里十分安静，桌上的资料已经按日期整理妥当。同事们陆续带着笔记本电脑来到工位，准备开始今天的讨论。咖啡机旁很快飘出淡淡的烘焙香气，大家打过招呼后便各自投入手头的计划与核对工作。',
      }],
    });
    tree = render();
    assert.ok(findBoardText(tree).length > 0, 'Missing language in partial cloud bundle should fall back to built-in passages');

    // Update corpusStore with matching 'en' entry while session is idle -> session refreshes automatically
    const customEn = {
      id: 'en-dyn-01',
      language: 'en',
      topic: 'nature',
      family: 'en-dyn-01',
      length: 'short',
      text: 'UNIQUE_DYNAMIC_CORPUS_TEXT marks the fresh river trail where morning mist clears slowly across the wooden bridge, while walkers greet each other gently along the bend before sunlight warms every stone bench and pine needle beside the quiet valley station today.',
    };
    corpusStore.save({ version: 2, revision: 9, entries: [customEn] });

    tree = render();
    const updatedText = findBoardText(tree);
    assert.ok(updatedText.startsWith('UNIQUE_DYNAMIC_CORPUS_TEXT'), `Expected dynamic passage, got: ${updatedText.slice(0, 60)}`);

    // Start typing so the session is active, then save another update -> active text must be preserved
    const textarea = findTextarea(tree);
    assert.ok(textarea);
    textarea.props.onInput({
      currentTarget: { value: 'U', selectionStart: 1, selectionEnd: 1 },
      nativeEvent: { isComposing: false, inputType: 'insertText' },
    });
    tree = render();

    const customEn2 = {
      id: 'en-dyn-02',
      language: 'en',
      topic: 'nature',
      family: 'en-dyn-02',
      length: 'short',
      text: 'SECOND_UPDATE_SHOULD_WAIT quietly outside the reading room window while early trains cross the valley bridge in clear autumn light, carrying notebooks, warm tea flasks, and maps toward the hillside market before noon.',
    };
    corpusStore.save({ version: 2, revision: 10, entries: [customEn2] });
    tree = render();
    assert.ok(findBoardText(tree).startsWith('UNIQUE_DYNAMIC_CORPUS_TEXT'), 'Active run should not be interrupted by background update');
  } finally {
    while (hooks.length) {
      const h = hooks.pop();
      h?.dispose?.();
    }
    globalThis.window = prevWindow;
    globalThis.document = prevDocument;
  }
});
