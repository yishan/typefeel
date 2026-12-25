export const LANGUAGES = ['en', 'zh', 'yue'];
export const TEXT_LENGTHS = ['short', 'medium', 'long'];

export const PASSAGE_LENGTHS = {
  short: { en: [40, 79], zh: [80, 159], yue: [80, 159] },
  medium: { en: [80, 139], zh: [160, 279], yue: [160, 279] },
  long: { en: [140, 220], zh: [280, 440], yue: [280, 440] },
};

const graphemes = new Intl.Segmenter(undefined, { granularity: 'grapheme' });
const words = new Intl.Segmenter('en', { granularity: 'word' });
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

export function hasUnsupportedCharacters(text, language) {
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
  return stack.length === 0 && !doubleOpen;
}

export function qualityIssues(text, language) {
  const issues = [];
  if (hasUnsupportedCharacters(text, language)) issues.push('unsupported_characters');
  if (!balancedPunctuation(text, language)) issues.push('unbalanced_punctuation');
  const terminal = language === 'en' ? /[.!?]['"]?$/ : /[。！？]['”]?$/;
  if (!terminal.test(text.trim())) issues.push('incomplete_ending');
  return issues;
}

/**
 * Validates an entire corpus bundle before publishing to Cloudflare R2.
 */
export function validateCorpus(data) {
  const errors = [];
  if (!data || typeof data !== 'object') return { valid: false, errors: ['invalid_bundle_root'] };
  if (data.version !== 2) errors.push(`unsupported_version:${data.version}`);
  if (!Array.isArray(data.entries)) return { valid: false, errors: ['entries_not_array'] };

  const ids = new Set();
  const validEntries = [];

  for (let i = 0; i < data.entries.length; i++) {
    const entry = data.entries[i];
    const prefix = `entry[${i}]`;
    if (!entry || typeof entry !== 'object') {
      errors.push(`${prefix}:not_an_object`);
      continue;
    }
    const { id, language, topic, family, length, text } = entry;
    if (typeof id !== 'string' || !id) {
      errors.push(`${prefix}:missing_id`);
      continue;
    }
    if (ids.has(id)) {
      errors.push(`${id}:duplicate_id`);
      continue;
    }
    ids.add(id);

    if (!LANGUAGES.includes(language)) {
      errors.push(`${id}:invalid_language:${language}`);
      continue;
    }
    if (!TEXT_LENGTHS.includes(length)) {
      errors.push(`${id}:invalid_length:${length}`);
      continue;
    }
    if (typeof text !== 'string' || !text.trim()) {
      errors.push(`${id}:empty_text`);
      continue;
    }
    if (typeof topic !== 'string' || !topic) {
      errors.push(`${id}:missing_topic`);
      continue;
    }
    if (typeof family !== 'string' || !family) {
      errors.push(`${id}:missing_family`);
      continue;
    }

    if (text !== normalizeText(text, language)) {
      errors.push(`${id}:noncanonical_typography`);
      continue;
    }

    const count = measure(text, language);
    const [min, max] = PASSAGE_LENGTHS[length][language];
    if (count < min || count > max) {
      errors.push(`${id}:length_out_of_bounds:${count}(expected:${min}-${max})`);
      continue;
    }

    const issues = qualityIssues(text, language);
    if (issues.length) {
      errors.push(`${id}:${issues.join(',')}`);
      continue;
    }

    validEntries.push(entry);
  }

  // Family progression check: medium must start with short, long must start with medium
  const byFamily = new Map();
  for (const entry of validEntries) {
    let variants = byFamily.get(entry.family);
    if (!variants) {
      variants = [];
      byFamily.set(entry.family, variants);
    }
    variants.push(entry);
  }
  for (const [family, variants] of byFamily) {
    const short = variants.find(e => e.length === 'short');
    const medium = variants.find(e => e.length === 'medium');
    const long = variants.find(e => e.length === 'long');

    if (short && medium && !medium.text.startsWith(short.text)) {
      errors.push(`${family}:medium_does_not_start_with_short`);
    }
    if (medium && long && !long.text.startsWith(medium.text)) {
      errors.push(`${family}:long_does_not_start_with_medium`);
    }
  }

  return {
    valid: errors.length === 0,
    errors,
    validEntries,
  };
}
