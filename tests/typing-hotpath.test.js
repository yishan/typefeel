import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
import { createPractice } from '../packages/practice/src/create-practice.js';
import { characters } from '../packages/practice/src/native-input.js';

const passages = JSON.parse(readFileSync(new URL('../data/passages.json', import.meta.url), 'utf8'));
const practiceSource = readFileSync(new URL('../packages/practice/src/create-practice.js', import.meta.url), 'utf8');

function buildZhPassage(graphemeCount) {
  const zh = passages.entries.filter(entry => entry.language === 'zh');
  let text = '';
  let index = 0;
  while (characters(text).length < graphemeCount) {
    text += zh[index % zh.length].text;
    index++;
  }
  return characters(text).slice(0, graphemeCount).join('');
}

function fullCountCorrect(text, typed) {
  const target = characters(text);
  const entered = characters(typed);
  let correct = 0;
  const len = Math.min(target.length, entered.length);
  for (let i = 0; i < len; i++) {
    if (entered[i] === target[i]) correct++;
  }
  return correct;
}

function createMemoHarness() {
  const hooks = [];
  let cursor = 0;
  let dirty = false;
  const pendingEffects = [];
  const memoCache = new Map();
  let boardRenders = 0;
  let chunkRenders = 0;

  const React = {
    createElement: (type, props, ...children) => ({ type, props: props || {}, children }),
    memo: (Component, areEqual) => {
      const wrapped = function MemoWrapper(props) { return Component(props); };
      wrapped.$$memo = true;
      wrapped.$$component = Component;
      wrapped.$$areEqual = areEqual || ((a, b) => {
        const ka = Object.keys(a);
        const kb = Object.keys(b);
        if (ka.length !== kb.length) return false;
        for (const key of ka) if (!Object.is(a[key], b[key])) return false;
        return true;
      });
      Object.defineProperty(wrapped, 'name', { value: Component.name });
      return wrapped;
    },
    useState(initial) {
      const index = cursor++;
      if (!(index in hooks)) hooks[index] = typeof initial === 'function' ? initial() : initial;
      return [hooks[index], update => {
        const next = typeof update === 'function' ? update(hooks[index]) : update;
        if (!Object.is(next, hooks[index])) dirty = true;
        hooks[index] = next;
      }];
    },
    useRef(initial) {
      const index = cursor++;
      return (hooks[index] ??= { current: initial });
    },
    useEffect(effect, deps) {
      const index = cursor++;
      const prev = hooks[index];
      if (prev && deps?.every((v, i) => Object.is(v, prev.deps[i]))) return;
      pendingEffects.push(() => {
        prev?.dispose?.();
        hooks[index] = { deps, dispose: effect() };
      });
    },
  };
  React.useLayoutEffect = React.useEffect;

  function reconcile(node, path = '0') {
    if (!node || typeof node !== 'object') return node;
    if (Array.isArray(node)) {
      return node.map((child, i) => reconcile(child, `${path}.${child?.props?.key ?? i}`));
    }
    if (typeof node.type === 'function') {
      if (node.type.$$memo) {
        const prev = memoCache.get(path);
        if (prev && node.type.$$areEqual(prev.props, node.props)) return prev.result;
        if (node.type.name === 'TextBoard') boardRenders++;
        if (node.type.name === 'TextBoardChunk') chunkRenders++;
        const out = reconcile(node.type.$$component(node.props), `${path}/0`);
        memoCache.set(path, { props: node.props, result: out });
        return out;
      }
      return reconcile(node.type(node.props), `${path}/0`);
    }
    if (node.children && node.children.length) {
      return { ...node, children: reconcile(node.children, `${path}/c`) };
    }
    return node;
  }

  return {
    React,
    render(Component) {
      let tree;
      do {
        dirty = false;
        cursor = 0;
        tree = Component();
        reconcile(tree);
        while (pendingEffects.length) pendingEffects.shift()();
      } while (dirty);
      return tree;
    },
    resetCounts() { boardRenders = 0; chunkRenders = 0; },
    counts() { return { boardRenders, chunkRenders }; },
  };
}

function findNode(node, predicate) {
  if (!node || typeof node !== 'object') return null;
  if (Array.isArray(node)) {
    for (const item of node) {
      const hit = findNode(item, predicate);
      if (hit) return hit;
    }
    return null;
  }
  if (predicate(node)) return node;
  return findNode(node.children, predicate);
}

function mountPracticeWithText(text, { language = 'zh', hints = 'off' } = {}) {
  const storage = new Map();
  storage.set('hotpath.exercise.v2', JSON.stringify({ version: 2, preset: 'long' }));
  storage.set('hotpath.annotations.v2', JSON.stringify({ version: 2, mode: hints, pinyinFormat: 'full', pinyinScheme: 'xiaohe' }));
  const timers = new Set();
  const prevWindow = globalThis.window;
  const prevDocument = globalThis.document;
  globalThis.window = {
    localStorage: { getItem: k => storage.get(k) ?? null, setItem: (k, v) => storage.set(k, v) },
    navigator: { platform: 'Linux' },
    addEventListener() {},
    removeEventListener() {},
    setInterval: cb => { timers.add(cb); return cb; },
    clearInterval: cb => timers.delete(cb),
    setTimeout: () => 1,
    clearTimeout() {},
    innerWidth: 1280,
    innerHeight: 800,
    getComputedStyle: () => ({ lineHeight: '48' }),
  };
  globalThis.document = {
    hidden: false,
    activeElement: null,
    addEventListener() {},
    removeEventListener() {},
    querySelector: () => null,
  };

  const harness = createMemoHarness();
  const { TypingPage, startWithText } = createPractice(harness.React, {
    id: 'web',
    storagePrefix: 'hotpath',
    locale: { getLanguage: () => language, subscribe: () => () => {} },
    loadPronunciation: async () => ({
      annotate: value => characters(value).map((char, idx) => ({ char, reading: 'pīn', wordStart: idx, wordEnd: idx + 1 })),
    }),
  });
  startWithText({
    language,
    length: 'long',
    text,
    source: { fingerprint: 'b'.repeat(64), sessionId: 'hotpath', title: 'Hotpath' },
  });

  let tree = harness.render(TypingPage);
  const input = { value: '', selectionStart: 0, selectionEnd: 0, blur() {}, focus() {} };

  return {
    harness,
    timers,
    input,
    render() { tree = harness.render(TypingPage); return tree; },
    boardProps() { return findNode(tree, n => n.type?.name === 'TextBoard').props; },
    edit(value, selectionEnd = value.length, inputType = 'insertText') {
      input.value = value;
      input.selectionStart = selectionEnd;
      input.selectionEnd = selectionEnd;
      findNode(tree, n => n.type === 'textarea').props.onInput({
        currentTarget: input,
        nativeEvent: { isComposing: false, inputType },
      });
      tree = harness.render(TypingPage);
    },
    imeCommit(value) {
      const ta = findNode(tree, n => n.type === 'textarea');
      ta.props.onCompositionStart({ data: 'pinyin', currentTarget: input });
      tree = harness.render(TypingPage);
      input.value = value;
      input.selectionStart = value.length;
      input.selectionEnd = value.length;
      findNode(tree, n => n.type === 'textarea').props.onCompositionEnd({ currentTarget: input });
      tree = harness.render(TypingPage);
    },
    tick() {
      for (const cb of [...timers]) cb();
      tree = harness.render(TypingPage);
    },
    cleanup() {
      globalThis.window = prevWindow;
      globalThis.document = prevDocument;
    },
  };
}

test('incremental correctCount and typedChars stay exact across appends, backspaces, mid-buffer edits, emoji and IME', () => {
  const text = '春天𠮷a👨‍👩‍👧‍👦e\u0301到了吗今天天气真好';
  const app = mountPracticeWithText(text);
  try {
    const steps = [
      () => app.edit('春'),
      () => app.imeCommit('春天𠮷'),
      () => app.edit('春天𠮷a👨‍👩‍👧‍👦e\u0301'),
      // Mid-buffer wrong replacement
      () => app.edit('春风𠮷a👨‍👩‍👧‍👦e\u0301', 2),
      // Mid-buffer insertion shifting tail
      () => app.edit('春风插𠮷a👨‍👩‍👧‍👦e\u0301', 3),
      // Mid-buffer deletion restoring alignment
      () => app.edit('春天𠮷a👨‍👩‍👧‍👦e\u0301', 2),
      // Backspace multi-codepoint grapheme
      () => app.edit('春天𠮷a👨‍👩‍👧‍👦'),
      () => app.edit('春天𠮷a'),
      // Append more via IME
      () => app.imeCommit('春天𠮷a👨‍👩‍👧‍👦e\u0301到了'),
    ];
    for (const step of steps) {
      step();
      const board = app.boardProps();
      assert.deepEqual(board.typedChars, characters(board.typed));
      assert.equal(board.typedChars.join(''), board.typed);
      // Verify per-character correctness classes match fullCountCorrect
      let matching = 0;
      for (let i = 0; i < board.typedChars.length; i++) {
        if (board.typedChars[i] === board.target[i]) matching++;
      }
      assert.equal(matching, fullCountCorrect(text, board.typed));
    }
    // Finish the passage and verify final result.correct matches fullCountCorrect
    app.edit(text);
    const resultNode = findNode(app.render(), n => n.props?.className === 'tp-result-grid');
    assert.ok(resultNode, 'finishing passage produces result grid');
    const correctItem = resultNode.children[2];
    assert.equal(correctItem.props.value, characters(text).length);
  } finally {
    app.cleanup();
  }
});

test('regression: 1,200-grapheme keystroke and 100ms tick never run full-passage segmentation or full-board renders', () => {
  const text = buildZhPassage(1200);
  const chars = characters(text);
  const app = mountPracticeWithText(text);
  const origSegment = Intl.Segmenter.prototype.segment;
  const segmentedLengths = [];
  try {
    // Advance to 50% typed (600 graphemes)
    app.edit(chars.slice(0, 600).join(''));

    // Spy on Intl.Segmenter.prototype.segment
    Intl.Segmenter.prototype.segment = function trackedSegment(input) {
      segmentedLengths.push(String(input).length);
      return origSegment.call(this, input);
    };

    // 1) 100ms timer tick must perform 0 segmentations and 0 TextBoard/chunk renders
    segmentedLengths.length = 0;
    app.harness.resetCounts();
    app.tick();
    assert.equal(segmentedLengths.length, 0, `100ms tick should not segment, saw lengths: ${segmentedLengths}`);
    assert.equal(app.harness.counts().boardRenders, 0, '100ms tick must not re-render TextBoard');
    assert.equal(app.harness.counts().chunkRenders, 0, '100ms tick must not re-render TextBoardChunk');

    // 2) Single keystroke append must segment only the tiny edited slice and render <= 2 chunks
    segmentedLengths.length = 0;
    app.harness.resetCounts();
    app.edit(chars.slice(0, 601).join(''));
    const maxSegmented = segmentedLengths.reduce((m, v) => Math.max(m, v), 0);
    assert.ok(maxSegmented <= 16, `keystroke segmented ${maxSegmented} chars (expected <= 16, no full-passage scan)`);
    assert.ok(app.harness.counts().chunkRenders >= 1 && app.harness.counts().chunkRenders <= 2,
      `keystroke rendered ${app.harness.counts().chunkRenders} chunks (expected 1-2, not all 19)`);
  } finally {
    Intl.Segmenter.prototype.segment = origSegment;
    app.cleanup();
  }
});

test('layout helpers batch reads before writes and cache lineHeight and fixedOffset without extra reflows', () => {
  const helpers = practiceSource.slice(practiceSource.indexOf('    function revealCaret('), practiceSource.indexOf('    const TextBoard'));
  let computedStyleCalls = 0;
  const context = vm.createContext({
    window: {
      getComputedStyle: viewport => { computedStyleCalls++; return { lineHeight: String(viewport.lineHeight) }; },
      innerHeight: 800,
      innerWidth: 1024,
    },
  });
  vm.runInContext(helpers, context);

  function createInstrumentedScene(fixedOffset = { left: 0, top: 0 }, lineHeight = 48, rows = 25) {
    const events = [];
    const state = { row: 0, scroll: 0, top: 100 };
    const first = {
      getBoundingClientRect: () => { events.push('read:first'); return { top: state.top + lineHeight - state.scroll }; },
    };
    const anchor = {
      getBoundingClientRect: () => {
        events.push('read:anchor');
        return { left: 150, top: state.top + (state.row + 1) * lineHeight - state.scroll, height: 24 };
      },
    };
    const viewport = {
      lineHeight,
      scrollHeight: (rows + 5) * lineHeight,
      clientHeight: 6 * lineHeight,
      getBoundingClientRect: () => { events.push('read:viewport'); return { left: 100, right: 900, top: state.top, bottom: state.top + 6 * lineHeight }; },
      querySelector: selector => selector === '[data-input-anchor]' ? anchor : selector === '.tp-char' ? first : null,
      get scrollTop() { return state.scroll; },
      set scrollTop(value) { events.push('write:scrollTop'); state.scroll = Math.max(0, Math.min((rows - 1) * lineHeight, value)); },
    };
    const makeFixed = name => {
      const style = {};
      return {
        style: new Proxy(style, {
          set(target, prop, value) { events.push(`write:${name}.${String(prop)}`); target[prop] = value; return true; },
        }),
        getBoundingClientRect: () => {
          events.push(`read:${name}`);
          return { left: parseFloat(style.left) + fixedOffset.left, top: parseFloat(style.top) + fixedOffset.top };
        },
      };
    };
    return { viewport, state, anchor, input: makeFixed('input'), preview: makeFixed('preview'), events };
  }

  for (const offset of [{ left: 0, top: 0 }, { left: 270, top: 60 }]) {
    computedStyleCalls = 0;
    const cache = { lineHeight: null, fixedOffset: null };
    const { viewport, state, anchor, input, preview, events } = createInstrumentedScene(offset);

    // Initial edit primes lineHeight and fixedOffset
    state.row = 1;
    const m1 = context.revealCaret(viewport, cache);
    context.positionInput(viewport, input, preview, cache, m1);
    assert.equal(computedStyleCalls, 1);

    // Subsequent row-scrolling edits must do all reads before any write (0 write-read-write reflows)
    for (const row of [2, 5, 10, 4]) {
      events.length = 0;
      state.row = row;
      const metrics = context.revealCaret(viewport, cache);
      context.positionInput(viewport, input, preview, cache, metrics);

      const firstWrite = events.findIndex(e => e.startsWith('write:'));
      const lastRead = events.findLastIndex(e => e.startsWith('read:'));
      assert.ok(firstWrite === -1 || lastRead < firstWrite,
        `expected all layout reads before writes, got sequence: ${events.join(', ')}`);
      assert.equal(computedStyleCalls, 1, 'lineHeight must stay cached across edits');

      // Verify exact alignment with caret after scroll
      const expectedTop = state.top + (state.row + 1) * 48 - state.scroll;
      assert.equal(parseFloat(input.style.left) + offset.left, 150);
      assert.equal(parseFloat(input.style.top) + offset.top, expectedTop);
      assert.equal(parseFloat(preview.style.top) + offset.top, expectedTop + 26);
    }
  }
});
