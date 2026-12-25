import {
  LANGUAGES,
  measure,
  normalizeText,
  hasUnsupportedCharacters,
  qualityIssues,
  prepareSignature,
  createDuplicateIndex,
} from './text-policy.js';
import { TEXT_LENGTHS, PASSAGE_LENGTHS } from './passage-lengths.js';
import { proseRuns, selectionLanguage } from './prose.js';
import { validateCorpusBundle } from './corpus-sync.js';

const sentenceSegmenter = new Intl.Segmenter(undefined, { granularity: 'sentence' });
const unsuitable = /(?:https?:\/\/|www\.)\S+|(?:\/(?:Users|home|tmp|etc|var)\/|[A-Z]:\\)\S+|\b(?:sk-[A-Za-z0-9_-]{12,}|gh[pousr]_[A-Za-z0-9_]{16,}|AKIA[A-Z0-9]{16})\b|(?:api[_ -]?key|access[_ -]?token|password|secret|密码|密钥)\s*[:=：]\s*\S+|-----BEGIN [A-Z ]*PRIVATE KEY|[\w.+-]+@[\w.-]+\.[A-Za-z]{2,}|\x1b\[|^\s*(?:\[?(?:INFO|DEBUG|ERROR|WARN)\b|Traceback|at \S+\s*\()/imu;

function sanitizeTopic(topic) {
  const clean = String(topic || 'notes').toLowerCase().replace(/[^a-z]/g, '');
  return clean || 'notes';
}

function formatFamilyId(language, topic, index) {
  return `${language}-${topic}-${String(index).padStart(2, '0')}`;
}

function preprocessRawText(rawText, language) {
  // Collapse soft line breaks directly between Han characters before normalizeText turns whitespace into ASCII spaces.
  const pre = language === 'en'
    ? rawText
    : rawText.replace(/(?<=\p{Script=Han})\r?\n(?=\p{Script=Han})/gu, '');
  return normalizeText(pre, language);
}

function cleanSentenceRuns(normalizedText, language) {
  const runs = [];
  let current = [];
  const flush = () => {
    if (current.length) {
      runs.push(current);
      current = [];
    }
  };
  for (const part of sentenceSegmenter.segment(normalizedText)) {
    const sentence = part.segment.trim();
    if (!sentence) continue;
    if (hasUnsupportedCharacters(sentence, language) || unsuitable.test(sentence)) {
      flush();
      continue;
    }
    current.push(sentence);
  }
  flush();
  return runs;
}

function isValidCandidate(text, language, tier) {
  if (!text || text !== normalizeText(text, language)) return false;
  const count = measure(text, language);
  const [min, max] = PASSAGE_LENGTHS[tier][language];
  if (count < min || count > max) return false;
  return qualityIssues(text, language).length === 0;
}

function tryPartitionRun(sentences, language) {
  const separator = language === 'en' ? ' ' : '';
  const [, shortMax] = PASSAGE_LENGTHS.short[language];
  const [, medMax] = PASSAGE_LENGTHS.medium[language];
  const [, longMax] = PASSAGE_LENGTHS.long[language];

  const prefixes = [];
  for (let i = 0; i < sentences.length; i++) {
    const joined = i === 0 ? sentences[0] : `${prefixes[i - 1].text}${separator}${sentences[i]}`;
    const count = measure(joined, language);
    prefixes.push({ text: joined, count });
    if (count > longMax) break;
  }

  for (let sIdx = 0; sIdx < prefixes.length; sIdx++) {
    if (prefixes[sIdx].count > shortMax) break;
    const shortText = prefixes[sIdx].text;
    if (!isValidCandidate(shortText, language, 'short')) continue;

    for (let mIdx = sIdx + 1; mIdx < prefixes.length; mIdx++) {
      if (prefixes[mIdx].count > medMax) break;
      const mediumText = prefixes[mIdx].text;
      if (!mediumText.startsWith(shortText)) continue;
      if (!isValidCandidate(mediumText, language, 'medium')) continue;

      // Prefer the longest valid continuation within the long tier budget.
      for (let lIdx = prefixes.length - 1; lIdx > mIdx; lIdx--) {
        if (prefixes[lIdx].count > longMax) continue;
        const longText = prefixes[lIdx].text;
        if (!longText.startsWith(mediumText)) continue;
        if (!isValidCandidate(longText, language, 'long')) continue;
        return { short: shortText, medium: mediumText, long: longText };
      }
    }
  }
  return null;
}

/**
 * Normalizes raw prose and splits it on sentence boundaries into a 3-tier
 * progressive family (short -> medium -> long).
 */
export function buildProgressiveFamily(rawText, { language = 'zh', topic = 'notes', familyIndex = 1 } = {}) {
  if (!LANGUAGES.includes(language)) {
    return { valid: false, reason: 'invalid_language' };
  }
  if (typeof rawText !== 'string' || !rawText.trim()) {
    return { valid: false, reason: 'empty_text' };
  }

  const normalized = preprocessRawText(rawText, language);
  if (!normalized) {
    return { valid: false, reason: 'empty_text' };
  }

  const runs = cleanSentenceRuns(normalized, language);
  if (!runs.length) {
    return { valid: false, reason: 'no_clean_sentences' };
  }

  const cleanTopic = sanitizeTopic(topic);
  const [longMin] = PASSAGE_LENGTHS.long[language];
  let hadLongEnoughRun = false;

  for (const run of runs) {
    // Allow skipping leading dependent sentences (e.g. "As mentioned above...") if needed.
    for (let start = 0; start < run.length; start++) {
      const slice = run.slice(start);
      const separator = language === 'en' ? ' ' : '';
      const totalCount = measure(slice.join(separator), language);
      if (totalCount < longMin) break;
      hadLongEnoughRun = true;

      const split = tryPartitionRun(slice, language);
      if (split) {
        const family = formatFamilyId(language, cleanTopic, familyIndex);
        return {
          valid: true,
          family,
          entries: [
            { id: family, language, topic: cleanTopic, text: split.short, family, length: 'short' },
            { id: `${family}-medium`, language, topic: cleanTopic, text: split.medium, family, length: 'medium' },
            { id: `${family}-long`, language, topic: cleanTopic, text: split.long, family, length: 'long' },
          ],
        };
      }
      // Only retry shifted start indices if sentence 0 failed context check.
      if (!qualityIssues(slice[0], language).includes('context')) break;
    }
  }

  return {
    valid: false,
    reason: hadLongEnoughRun ? 'cannot_partition_tiers' : 'insufficient_length',
  };
}

function checkFamilyProgression(entries) {
  const errors = [];
  const byFamily = new Map();
  for (const entry of entries) {
    if (!byFamily.has(entry.family)) byFamily.set(entry.family, []);
    byFamily.get(entry.family).push(entry);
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
  return errors;
}

function looksLikeMarkdown(text) {
  return /(?:^#{1,6}\s|^```|^>\s|^[-*+]\s|\[[^\]]+\]\([^)]+\))/m.test(text);
}

/**
 * Cleans, tiers, deduplicates, and validates raw, structured, or Markdown
 * practice inputs into a Type Feel v2 corpus bundle.
 */
export function ingestCorpus(inputs, {
  baseBundle = null,
  defaultLanguage = 'zh',
  defaultTopic = 'notes',
  revision,
} = {}) {
  const items = Array.isArray(inputs)
    ? inputs
    : (Array.isArray(inputs?.entries) ? inputs.entries : (inputs == null ? [] : [inputs]));

  const existingEntries = Array.isArray(baseBundle?.entries) ? [...baseBundle.entries] : [];
  const usedIds = new Set(existingEntries.map(e => e.id));
  const usedFamilies = new Set(existingEntries.map(e => e.family));
  const maxFamilyIndex = new Map();

  for (const entry of existingEntries) {
    const match = /^([a-z]+-[a-z]+)-(\d+)$/.exec(entry.family || '');
    if (match) {
      const key = match[1];
      maxFamilyIndex.set(key, Math.max(maxFamilyIndex.get(key) || 0, Number(match[2])));
    }
  }

  const peekIndexFor = (language, topic) => {
    const key = `${language}-${topic}`;
    let next = (maxFamilyIndex.get(key) || 0) + 1;
    while (usedFamilies.has(formatFamilyId(language, topic, next))) {
      next += 1;
    }
    return next;
  };

  const resolveLanguage = (rawLang, sampleText) => {
    const candidate = rawLang ?? defaultLanguage;
    return candidate === 'auto' ? selectionLanguage(sampleText) : candidate;
  };

  const addedEntries = [];
  const skipped = [];
  const duplicateIndexes = new Map();
  const getDuplicateIndex = language => {
    let index = duplicateIndexes.get(language);
    if (!index) {
      index = createDuplicateIndex();
      duplicateIndexes.set(language, index);
    }
    return index;
  };
  for (const entry of existingEntries) {
    getDuplicateIndex(entry.language).add(entry.text, entry.family);
  }

  const isDuplicate = (textOrPrepared, language, ownFamily = null) => {
    const index = duplicateIndexes.get(language);
    if (!index) return false;
    return index.hasNearDuplicate(textOrPrepared, family => family !== ownFamily);
  };

  const addFamilyEntries = (entries, index) => {
    for (const entry of entries) {
      if (usedIds.has(entry.id)) {
        skipped.push({ index, reason: 'duplicate_id', id: entry.id });
        return false;
      }
    }
    const representative = entries.find(e => e.length === 'long') || entries[entries.length - 1];
    const preparedEntries = entries.map(entry => ({ entry, prepared: prepareSignature(entry.text) }));
    if (preparedEntries.some(({ entry, prepared }) => isDuplicate(prepared, entry.language, entry.family))) {
      skipped.push({ index, reason: 'near_duplicate', family: representative.family });
      return false;
    }
    usedFamilies.add(representative.family);
    const match = /^([a-z]+-[a-z]+)-(\d+)$/.exec(representative.family);
    if (match) {
      maxFamilyIndex.set(match[1], Math.max(maxFamilyIndex.get(match[1]) || 0, Number(match[2])));
    }
    for (const { entry, prepared } of preparedEntries) {
      usedIds.add(entry.id);
      addedEntries.push(entry);
      getDuplicateIndex(entry.language).add(prepared, entry.family);
    }
    return true;
  };

  for (let index = 0; index < items.length; index++) {
    const item = items[index];
    if (!item) {
      skipped.push({ index, reason: 'empty_item' });
      continue;
    }

    // Case A: Explicit 3-tier family object { short, medium, long, language, topic, family }
    if (typeof item === 'object' && typeof item.short === 'string' && typeof item.medium === 'string' && typeof item.long === 'string') {
      const language = resolveLanguage(item.language, item.long);
      if (!LANGUAGES.includes(language)) {
        skipped.push({ index, reason: 'invalid_language', language });
        continue;
      }
      const topic = sanitizeTopic(item.topic || defaultTopic);
      const shortText = preprocessRawText(item.short, language);
      const mediumText = preprocessRawText(item.medium, language);
      const longText = preprocessRawText(item.long, language);

      if (!mediumText.startsWith(shortText) || !longText.startsWith(mediumText)) {
        skipped.push({ index, reason: 'invalid_progression' });
        continue;
      }
      if (!isValidCandidate(shortText, language, 'short')
        || !isValidCandidate(mediumText, language, 'medium')
        || !isValidCandidate(longText, language, 'long')) {
        skipped.push({ index, reason: 'quality_or_length_failed' });
        continue;
      }

      const explicitFamily = typeof item.family === 'string' && /^[a-z]+-[a-z]+-\d{2,}$/.test(item.family) && !usedFamilies.has(item.family)
        ? item.family
        : formatFamilyId(language, topic, peekIndexFor(language, topic));

      addFamilyEntries([
        { id: explicitFamily, language, topic, text: shortText, family: explicitFamily, length: 'short' },
        { id: `${explicitFamily}-medium`, language, topic, text: mediumText, family: explicitFamily, length: 'medium' },
        { id: `${explicitFamily}-long`, language, topic, text: longText, family: explicitFamily, length: 'long' },
      ], index);
      continue;
    }

    // Case B: Pre-structured single entry { id, language, topic, family, length, text }
    if (typeof item === 'object' && typeof item.id === 'string' && typeof item.text === 'string' && TEXT_LENGTHS.includes(item.length)) {
      const language = resolveLanguage(item.language, item.text);
      const length = item.length;
      if (!LANGUAGES.includes(language)) {
        skipped.push({ index, reason: 'invalid_language', id: item.id });
        continue;
      }
      if (!item.id || usedIds.has(item.id)) {
        skipped.push({ index, reason: 'duplicate_or_missing_id', id: item.id });
        continue;
      }
      const topic = sanitizeTopic(item.topic || defaultTopic);
      const family = typeof item.family === 'string' && item.family ? item.family : item.id.replace(/-(?:medium|long)$/, '');
      const text = preprocessRawText(item.text, language);
      if (!isValidCandidate(text, language, length)) {
        skipped.push({ index, reason: 'quality_or_length_failed', id: item.id });
        continue;
      }
      const prepared = prepareSignature(text);
      if (isDuplicate(prepared, language, family)) {
        skipped.push({ index, reason: 'near_duplicate', id: item.id });
        continue;
      }
      usedIds.add(item.id);
      usedFamilies.add(family);
      const match = /^([a-z]+-[a-z]+)-(\d+)$/.exec(family);
      if (match) {
        maxFamilyIndex.set(match[1], Math.max(maxFamilyIndex.get(match[1]) || 0, Number(match[2])));
      }
      addedEntries.push({ id: item.id, language, topic, text, family, length });
      getDuplicateIndex(language).add(prepared, family);
      continue;
    }

    // Case C: Raw prose or Markdown
    const isMarkdownObj = typeof item === 'object' && typeof item.markdown === 'string';
    const rawString = typeof item === 'string'
      ? item
      : (isMarkdownObj ? item.markdown : (typeof item === 'object' && typeof item.text === 'string' ? item.text : null));

    if (typeof rawString !== 'string' || !rawString.trim()) {
      skipped.push({ index, reason: 'unrecognized_or_empty_input' });
      continue;
    }

    const explicitLang = typeof item === 'object' ? item.language : undefined;
    if (explicitLang && explicitLang !== 'auto' && !LANGUAGES.includes(explicitLang)) {
      skipped.push({ index, reason: 'invalid_language', language: explicitLang });
      continue;
    }
    const topic = sanitizeTopic((typeof item === 'object' && item.topic) || defaultTopic);

    const blocks = isMarkdownObj || (typeof item === 'object' && item.format === 'markdown') || looksLikeMarkdown(rawString)
      ? proseRuns(rawString).map(run => run.text)
      : [rawString];

    if (!blocks.length) {
      skipped.push({ index, reason: 'no_prose_runs' });
      continue;
    }

    for (const block of blocks) {
      const language = resolveLanguage(explicitLang, block);
      if (!LANGUAGES.includes(language)) {
        skipped.push({ index, reason: 'invalid_language', language });
        continue;
      }
      const idx = peekIndexFor(language, topic);
      const built = buildProgressiveFamily(block, { language, topic, familyIndex: idx });
      if (!built.valid) {
        skipped.push({ index, reason: built.reason });
        continue;
      }
      addFamilyEntries(built.entries, index);
    }
  }

  const allEntries = [...existingEntries, ...addedEntries];
  const bundle = {
    version: 2,
    ...(revision != null ? { revision } : (baseBundle?.revision != null ? { revision: baseBundle.revision + 1 } : {})),
    license: baseBundle?.license || 'MIT',
    provenance: baseBundle?.provenance || {
      kind: 'curated',
      description: 'Curated typing practice corpus.',
    },
    updatedAt: new Date().toISOString(),
    entries: allEntries,
  };

  const validation = validateCorpusBundle(bundle);
  const progressionErrors = checkFamilyProgression(allEntries);
  const errors = [...validation.errors, ...progressionErrors];

  const stats = {};
  for (const entry of allEntries) {
    stats[entry.language] ??= { short: 0, medium: 0, long: 0 };
    stats[entry.language][entry.length] += 1;
  }

  return {
    valid: errors.length === 0,
    bundle,
    addedEntries,
    skipped,
    errors,
    stats,
  };
}
