// Shared by local conversation extraction and the offline corpus validator.
// Normalize typography only. Symbols with semantic meaning remain in place
// so the quality gate rejects their sentence instead of changing its meaning.
export const LANGUAGES = ['en', 'zh', 'yue'];
import { PASSAGE_LENGTHS } from './passage-lengths.js';
export const LENGTHS = PASSAGE_LENGTHS.short;
const graphemes = new Intl.Segmenter(undefined, { granularity: 'grapheme' });
const words = new Intl.Segmenter('en', { granularity: 'word' });
const cantonese = /我哋|你哋|佢哋|屋企|而家|聽日|尋日|噚日|傾偈|食嘢|唔|冇|咗|嘅|喺|嚟|啲|嗰|咁|佢|嘢|攞|睇|畀/gu;
const EMOJI_OR_KEYCAP = /\p{Extended_Pictographic}|\p{Regional_Indicator}|\u20e3/u;
const SAFE_BMP_GRAPHEMES = /^[\u0020-\u007E\u2018\u2019\u201C\u201D\u3001\u3002\u300A-\u300F\u4E00-\u9FFF\uFF01\uFF08\uFF09\uFF0C\uFF1A\uFF1B\uFF1F]*$/;

export function measure(text, language) {
  if (language === 'en') {
    let count = 0;
    for (const part of words.segment(text)) {
      if (part.isWordLike) count++;
    }
    return count;
  }
  if (SAFE_BMP_GRAPHEMES.test(text)) return text.length;
  let count = 0;
  for (const _ of graphemes.segment(text)) count++;
  return count;
}

export function matchesLanguage(text, language) {
  const han = (text.match(/\p{Script=Han}/gu) || []).length;
  const letters = (text.match(/\p{L}/gu) || []).length;
  const yue = [...text.matchAll(cantonese)].length >= 2;
  if (language === 'en') return han === 0 && /[A-Za-z]/.test(text) && letters / Math.max(1, text.length) > .5;
  return han / Math.max(1, letters) >= .6 && (language === 'yue' ? yue : !yue);
}

export function normalizeText(text, language) {
  const nfc = text.normalize('NFC');
  let value = nfc;
  if (EMOJI_OR_KEYCAP.test(nfc)) {
    let out = '';
    for (const { segment } of graphemes.segment(nfc)) {
      out += EMOJI_OR_KEYCAP.test(segment) ? ' ' : segment;
    }
    value = out;
  }
  value = value.replace(/[\u00ad\u200b-\u200f\u202a-\u202e\u2060-\u206f\ufeff]/gu, '')
    .replace(/[Ａ-Ｚａ-ｚ０-９]/gu, char => String.fromCharCode(char.charCodeAt(0) - 0xfee0))
    .replace(/[‘’‚‛＇]/gu, "'");
  if (language === 'en') {
    value = value.replace(/[“”„‟＂「」『』]/gu, '"')
      .replace(/[，。！？；：（）]/gu, char => ({ '，': ',', '。': '.', '！': '!', '？': '?', '；': ';', '：': ':', '（': '(', '）': ')' })[char]);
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

export function hasUnsupportedCharacters(text, language) {
  // Keep ordinary punctuation and Latin contractions. Math, hotkeys, paths,
  // arrows and decorative alphabets do not become a typing obstacle.
  return language === 'en'
    ? /[^\p{Script=Latin}\p{M}0-9 .,!?;:'"()%\-]/u.test(text)
    : /[^\p{Script=Han}\p{Script=Latin}\p{M}0-9 .,!?;:'()%\-、，。！？；：“”（）]/u.test(text);
}

export function balancedPunctuation(text, language) {
  const stack = [];
  const pairs = { ')': '(', '）': '（', '”': '“' };
  let doubleOpen = false;
  for (const char of text) {
    if (char === '"' && language === 'en') { doubleOpen = !doubleOpen; continue; }
    if ('(（“'.includes(char)) stack.push(char);
    else if (pairs[char] && stack.pop() !== pairs[char]) return false;
  }
  return !stack.length && !doubleOpen;
}

export function qualityIssues(text, language) {
  if (!LANGUAGES.includes(language)) return ['language'];
  const issues = [];
  if (!matchesLanguage(text, language)) issues.push('language');
  if (hasUnsupportedCharacters(text, language)) issues.push('characters');
  if (!balancedPunctuation(text, language)) issues.push('punctuation');
  if (!/[.!?。！？]["”')）]*$/u.test(text)) issues.push('incomplete');
  if (/^(?:as (?:mentioned|shown) (?:above|below)|(?:the )?(?:above|following) (?:answer|list|table)|以上|上述|如下|第[二三四五六七八九十][点步項项]|上面提到|以下係|上面嗰段)/iu.test(text)) issues.push('context');
  return issues;
}

export function textSignature(text) { return text.toLowerCase().replace(/[^\p{L}\p{N}]/gu, ''); }

function buildFourGrams(signature) {
  const grams = new Set();
  for (let i = 0; i <= signature.length - 4; i++) {
    grams.add(signature.slice(i, i + 4));
  }
  return grams;
}

function sharesNearDuplicateGrams(x, y) {
  const total = x.size + y.size;
  if (total === 0) return false;
  const [small, large] = x.size <= y.size ? [x, y] : [y, x];
  if (2 * small.size / total < 0.88) return false;
  let shared = 0;
  let remaining = small.size;
  for (const item of small) {
    remaining--;
    if (large.has(item)) {
      shared++;
      if (2 * shared / total >= 0.88) return true;
    } else if (2 * (shared + remaining) / total < 0.88) {
      return false;
    }
  }
  return 2 * shared / total >= 0.88;
}

export function prepareSignature(text) {
  const signature = textSignature(text);
  return { signature, length: signature.length, grams: buildFourGrams(signature) };
}

export function nearDuplicatePrepared(left, right) {
  if (left.signature === right.signature) return true;
  if (Math.min(left.length, right.length) / Math.max(left.length, right.length) < .8) return false;
  return sharesNearDuplicateGrams(left.grams, right.grams);
}

export function createDuplicateIndex() {
  const entries = [];
  const exact = new Map();

  function add(textOrPrepared, meta = undefined) {
    const prepared = typeof textOrPrepared === 'string'
      ? prepareSignature(textOrPrepared)
      : textOrPrepared;
    const item = { prepared, meta };
    entries.push(item);
    let bucket = exact.get(prepared.signature);
    if (!bucket) {
      bucket = [];
      exact.set(prepared.signature, bucket);
    }
    bucket.push(item);
    return prepared;
  }

  function hasNearDuplicate(textOrPrepared, shouldCompare = null) {
    const prepared = typeof textOrPrepared === 'string'
      ? prepareSignature(textOrPrepared)
      : textOrPrepared;
    const exactMatches = exact.get(prepared.signature);
    if (exactMatches) {
      if (!shouldCompare) return true;
      for (const item of exactMatches) {
        if (shouldCompare(item.meta)) return true;
      }
    }
    for (const item of entries) {
      if (shouldCompare && !shouldCompare(item.meta)) continue;
      if (nearDuplicatePrepared(item.prepared, prepared)) return true;
    }
    return false;
  }

  return { add, hasNearDuplicate };
}

export function nearDuplicate(left, right) {
  const a = textSignature(left), b = textSignature(right);
  if (a === b) return true;
  if (Math.min(a.length, b.length) / Math.max(a.length, b.length) < .8) return false;
  return sharesNearDuplicateGrams(buildFourGrams(a), buildFourGrams(b));
}
