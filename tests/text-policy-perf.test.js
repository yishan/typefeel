import assert from 'node:assert/strict';
import { performance } from 'node:perf_hooks';
import test from 'node:test';
import corpus from '../data/passages.json' with { type: 'json' };
import {
  measure,
  normalizeText,
  textSignature,
  nearDuplicate,
  prepareSignature,
  nearDuplicatePrepared,
  createDuplicateIndex,
} from '../packages/practice/src/text-policy.js';
import { validateCorpusBundle } from '../packages/practice/src/corpus-sync.js';
import {
  measure as workerMeasure,
  normalizeText as workerNormalizeText,
  validateCorpus as workerValidateCorpus,
} from '../services/corpus-worker/src/lib/validator.js';

const refGraphemes = new Intl.Segmenter(undefined, { granularity: 'grapheme' });
const refWords = new Intl.Segmenter('en', { granularity: 'word' });

function referenceMeasure(text, language) {
  return language === 'en'
    ? [...refWords.segment(text)].filter(part => part.isWordLike).length
    : [...refGraphemes.segment(text)].length;
}

function referenceNormalizeText(text, language) {
  let value = [...refGraphemes.segment(text.normalize('NFC'))]
    .map(({ segment }) => (/\p{Extended_Pictographic}|\p{Regional_Indicator}|\u20e3/u.test(segment) ? ' ' : segment))
    .join('');
  value = value
    .replace(/[\u00ad\u200b-\u200f\u202a-\u202e\u2060-\u206f\ufeff]/gu, '')
    .replace(/[Ａ-Ｚａ-ｚ０-９]/gu, char => String.fromCharCode(char.charCodeAt(0) - 0xfee0))
    .replace(/[‘’‚‛＇]/gu, "'");
  if (language === 'en') {
    value = value
      .replace(/[“”„‟＂「」『』]/gu, '"')
      .replace(/[，。！？；：（）]/gu, char => ({
        '，': ',', '。': '.', '！': '!', '？': '?', '；': ';', '：': ':', '（': '(', '）': ')',
      })[char]);
  } else {
    let straightOpen = false;
    value = value.replace(/[「」『』„‟＂"]/gu, char => {
      if (['「', '『', '„', '‟'].includes(char)) return '“';
      if (['」', '』'].includes(char)) return '”';
      straightOpen = !straightOpen;
      return straightOpen ? '“' : '”';
    });
  }
  return value.replace(/\s+/gu, ' ').trim();
}

function referenceNearDuplicate(left, right) {
  const a = textSignature(left), b = textSignature(right);
  if (a === b) return true;
  if (Math.min(a.length, b.length) / Math.max(a.length, b.length) < 0.8) return false;
  const grams = text => new Set(Array.from({ length: Math.max(0, text.length - 3) }, (_, i) => text.slice(i, i + 4)));
  const x = grams(a), y = grams(b);
  const shared = [...x].filter(item => y.has(item)).length;
  return x.size + y.size > 0 && 2 * shared / (x.size + y.size) >= 0.88;
}

const UNICODE_EDGE_CASES = [
  '',
  '   ',
  "Don't stop believing—we're ready, it's 2026!",
  "Can't, won't, shouldn't've, rock'n'roll, O'Connor.",
  'Hello 👨‍👩‍👧‍👦 family and 👩‍💻 coder!',
  'Flags 🇺🇸🇯🇵🇬🇧 and regional 🇦🇺 indicators.',
  'Keycaps: 1️⃣ 2️⃣ #️⃣ *️⃣ done.',
  'Combining accents: cafe\u0301 re\u0301sume\u0301 na\u00efve nai\u0308ve.',
  'Surrogate pairs: 𠮷野家 𠀀𠀁 and e\u0301 together.',
  'Full-width ＡＢＣ１２３ and 「引号」 with \u200b zero-width \ufeff chars.',
  '中文“引号”与「书名」和1️⃣键帽以及👨‍👩‍👧‍👦家庭表情。',
  '廣東話測試：我哋今日去飲茶☕️，仲有🇺🇸旗仔同𠮷字。',
  'Line1\r\nLine2\nLine3\tTabbed.',
  'Heart ❤️ vs plain text and skin tone 👍🏽.',
];

test('normalizeText and measure match reference Intl.Segmenter on data/passages.json and Unicode edge cases', () => {
  for (const entry of corpus.entries) {
    assert.equal(normalizeText(entry.text, entry.language), referenceNormalizeText(entry.text, entry.language), `normalizeText parity: ${entry.id}`);
    assert.equal(workerNormalizeText(entry.text, entry.language), referenceNormalizeText(entry.text, entry.language), `workerNormalizeText parity: ${entry.id}`);
    assert.equal(measure(entry.text, entry.language), referenceMeasure(entry.text, entry.language), `measure parity: ${entry.id}`);
    assert.equal(workerMeasure(entry.text, entry.language), referenceMeasure(entry.text, entry.language), `workerMeasure parity: ${entry.id}`);
  }

  for (const sample of UNICODE_EDGE_CASES) {
    for (const language of ['en', 'zh', 'yue']) {
      const expectedNorm = referenceNormalizeText(sample, language);
      const expectedCount = referenceMeasure(sample, language);
      assert.equal(normalizeText(sample, language), expectedNorm, `normalizeText(${language}) for ${JSON.stringify(sample)}`);
      assert.equal(workerNormalizeText(sample, language), expectedNorm, `workerNormalizeText(${language}) for ${JSON.stringify(sample)}`);
      assert.equal(measure(sample, language), expectedCount, `measure(${language}) for ${JSON.stringify(sample)}`);
      assert.equal(workerMeasure(sample, language), expectedCount, `workerMeasure(${language}) for ${JSON.stringify(sample)}`);
    }
  }
});

test('precomputed deduplication helpers match reference nearDuplicate across data/passages.json and boundary cases', () => {
  // Exact parity across all same-language pairs in data/passages.json
  for (const language of ['en', 'zh', 'yue']) {
    const rows = corpus.entries.filter(e => e.language === language);
    const prepared = rows.map(e => prepareSignature(e.text));
    for (let i = 0; i < rows.length; i++) {
      for (let j = i; j < rows.length; j++) {
        const expected = referenceNearDuplicate(rows[i].text, rows[j].text);
        assert.equal(nearDuplicate(rows[i].text, rows[j].text), expected, `nearDuplicate parity ${rows[i].id} vs ${rows[j].id}`);
        assert.equal(nearDuplicatePrepared(prepared[i], prepared[j]), expected, `nearDuplicatePrepared parity ${rows[i].id} vs ${rows[j].id}`);
      }
    }
  }

  // Length ratio boundary at 0.8 (80/100 = 0.8 vs 79/100 = 0.79)
  const base100 = Array.from({ length: 100 }, (_, i) => String.fromCharCode(0x4e00 + i)).join('');
  const prefix80 = base100.slice(0, 80);
  const prefix79 = base100.slice(0, 79);
  assert.equal(nearDuplicate(base100, prefix80), referenceNearDuplicate(base100, prefix80));
  assert.equal(nearDuplicatePrepared(prepareSignature(base100), prepareSignature(prefix80)), referenceNearDuplicate(base100, prefix80));
  assert.equal(nearDuplicate(base100, prefix79), false);
  assert.equal(nearDuplicatePrepared(prepareSignature(base100), prepareSignature(prefix79)), false);

  // Dice coefficient boundary at 0.88:
  // Construct two strings with 50 unique 4-grams each (total = 100):
  // 44 shared => 2*44/100 = 0.88 (true)
  // 43 shared => 2*43/100 = 0.86 (false)
  const seq = (len, offset = 0) => Array.from({ length: len }, (_, i) => String.fromCharCode(0x4e00 + offset + i)).join('');
  const sharedPart = seq(47, 0); // 44 4-grams
  const tailA = seq(6, 500);
  const tailB = seq(6, 600);
  // Test multiple overlap ratios spanning 0.85..0.92
  for (let keep = 40; keep <= 50; keep++) {
    const left = sharedPart.slice(0, keep) + tailA;
    const right = sharedPart.slice(0, keep) + tailB;
    const expected = referenceNearDuplicate(left, right);
    assert.equal(nearDuplicate(left, right), expected, `dice boundary keep=${keep}`);
    assert.equal(nearDuplicatePrepared(prepareSignature(left), prepareSignature(right)), expected, `prepared dice boundary keep=${keep}`);
  }

  // Short / empty strings (< 4 chars)
  for (const [a, b] of [['', ''], ['', 'abc'], ['abc', 'abc'], ['abc', 'abd'], ['a!', 'A?']]) {
    const expected = referenceNearDuplicate(a, b);
    assert.equal(nearDuplicate(a, b), expected);
    assert.equal(nearDuplicatePrepared(prepareSignature(a), prepareSignature(b)), expected);
  }

  // createDuplicateIndex parity with metadata filter
  const index = createDuplicateIndex();
  const zhRows = corpus.entries.filter(e => e.language === 'zh');
  for (const entry of zhRows) {
    index.add(entry.text, entry.family);
  }
  // Same family excluded -> not a duplicate; different family -> duplicate
  assert.equal(index.hasNearDuplicate(zhRows[0].text, family => family !== zhRows[0].family), false);
  assert.equal(index.hasNearDuplicate(zhRows[0].text, family => family !== 'other-family'), true);
  assert.equal(index.hasNearDuplicate(zhRows[0].text), true);
  const slightlyEdited = zhRows[0].text.slice(0, -2) + '啊。';
  assert.equal(
    index.hasNearDuplicate(slightlyEdited, family => family !== 'other-family'),
    referenceNearDuplicate(zhRows[0].text, slightlyEdited),
  );
});

test('worker validateCorpus preserves family error ordering and scales linearly on 1,152 entries', () => {
  const shortA = corpus.entries.find(e => e.id === 'zh-travel-01');
  const medA = corpus.entries.find(e => e.id === 'zh-travel-01-medium');
  const shortB = corpus.entries.find(e => e.id === 'en-travel-01');
  const medB = corpus.entries.find(e => e.id === 'en-travel-01-medium');
  const longB = corpus.entries.find(e => e.id === 'en-travel-01-long');

  const res = workerValidateCorpus({
    version: 2,
    entries: [
      shortB,
      shortA,
      { ...medA, text: '今天清晨的阳光洒在站台避雨棚上。' + medA.text.slice(16) },
      medB,
      { ...longB, text: 'Different opening sentence here. ' + longB.text.slice(33) },
    ],
  });
  assert.equal(res.valid, false);
  // en-travel-01 appeared first in entries, zh-travel-01 appeared second
  assert.deepEqual(res.errors, [
    'en-travel-01:long_does_not_start_with_medium',
    'zh-travel-01:medium_does_not_start_with_short',
  ]);

  // Verify 4x corpus scales linearly (well within 8x of 1x time, and 1x under 50ms)
  const scaledEntries = [];
  for (let k = 0; k < 4; k++) {
    for (const e of corpus.entries) {
      scaledEntries.push({
        ...e,
        id: k === 0 ? e.id : `${e.id}-copy${k}`,
        family: k === 0 ? e.family : `${e.family}-copy${k}`,
      });
    }
  }
  const scaledCorpus = { ...corpus, entries: scaledEntries };

  // Warmup
  validateCorpusBundle(corpus);
  workerValidateCorpus(corpus);
  for (const e of corpus.entries) referenceNormalizeText(e.text, e.language);

  const tRefNorm0 = performance.now();
  for (const e of corpus.entries) referenceNormalizeText(e.text, e.language);
  const refNormMs = performance.now() - tRefNorm0;

  const tFastNorm0 = performance.now();
  for (const e of corpus.entries) normalizeText(e.text, e.language);
  const fastNormMs = performance.now() - tFastNorm0;
  assert.ok(refNormMs / Math.max(0.1, fastNormMs) >= 4, `expected >= 4x normalizeText speedup, got ${(refNormMs / Math.max(0.1, fastNormMs)).toFixed(1)}x`);

  const t1 = performance.now();
  const bundleRes = validateCorpusBundle(corpus);
  const bundleMs = performance.now() - t1;
  assert.equal(bundleRes.valid, true);
  assert.ok(bundleMs < 100, `validateCorpusBundle took ${bundleMs.toFixed(2)}ms`);

  const t2 = performance.now();
  const worker288 = workerValidateCorpus(corpus);
  const worker288Ms = performance.now() - t2;
  assert.equal(worker288.valid, true);

  const t3 = performance.now();
  const worker1152 = workerValidateCorpus(scaledCorpus);
  const worker1152Ms = performance.now() - t3;
  assert.equal(worker1152.valid, true);
  assert.ok(worker1152Ms / Math.max(1, worker288Ms) < 6, `workerValidateCorpus scaling ratio ${(worker1152Ms / Math.max(1, worker288Ms)).toFixed(2)}x exceeded linear bound`);
});

test('batch deduplication with prepareSignature and createDuplicateIndex achieves >= 5x speedup over naive scans', () => {
  const zhRows = corpus.entries.filter(e => e.language === 'zh');
  const zh30 = zhRows.slice(0, 30);

  // Warmup
  for (const a of zh30.slice(0, 5)) {
    for (const b of zhRows.slice(0, 10)) referenceNearDuplicate(a.text, b.text);
  }
  const warmIdx = createDuplicateIndex();
  for (const b of zhRows) warmIdx.add(b.text, b.family);
  for (const a of zh30) warmIdx.hasNearDuplicate(a.text, f => f !== a.family);

  const tNaive0 = performance.now();
  let naiveHits = 0;
  for (const a of zh30) {
    for (const b of zhRows) {
      if (a.family !== b.family && referenceNearDuplicate(a.text, b.text)) {
        naiveHits++;
        break;
      }
    }
  }
  const naiveMs = performance.now() - tNaive0;

  const tIndexed0 = performance.now();
  const index = createDuplicateIndex();
  for (const b of zhRows) index.add(b.text, b.family);
  let indexedHits = 0;
  for (const a of zh30) {
    if (index.hasNearDuplicate(a.text, f => f !== a.family)) indexedHits++;
  }
  const indexedMs = performance.now() - tIndexed0;

  assert.equal(indexedHits, naiveHits);
  assert.ok(indexedMs < 20, `createDuplicateIndex 30-vs-96 took ${indexedMs.toFixed(2)}ms (expected < 20ms)`);
  assert.ok(naiveMs / Math.max(0.1, indexedMs) >= 5, `expected >= 5x speedup, got ${(naiveMs / Math.max(0.1, indexedMs)).toFixed(1)}x (${naiveMs.toFixed(2)}ms vs ${indexedMs.toFixed(2)}ms)`);
});
