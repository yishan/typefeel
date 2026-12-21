import { LANGUAGES, measure, normalizeText, qualityIssues } from './text-policy.js';
import { TEXT_LENGTHS, PASSAGE_LENGTHS } from './passage-lengths.js';

/**
 * Verifies that progressive passage variants within each family extend
 * strictly from short -> medium -> long.
 */
export function checkFamilyProgression(entries) {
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

/**
 * Validates a corpus bundle against Type Feel length policies,
 * canonical typography, quality gate rules, and optional family progression.
 */
export function validateCorpusBundle(data, { checkProgression = false } = {}) {
  const errors = [];
  if (!data || typeof data !== 'object') {
    return { valid: false, errors: ['invalid_bundle_root'], validEntries: [] };
  }
  if (data.version !== 2) errors.push(`unsupported_version:${data.version}`);
  if (!Array.isArray(data.entries)) {
    return { valid: false, errors: ['entries_not_array'], validEntries: [] };
  }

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

    // Typography check
    if (text !== normalizeText(text, language)) {
      errors.push(`${id}:noncanonical_typography`);
      continue;
    }

    // Length check
    const count = measure(text, language);
    const [min, max] = PASSAGE_LENGTHS[length][language];
    if (count < min || count > max) {
      errors.push(`${id}:length_out_of_bounds:${count}(expected:${min}-${max})`);
      continue;
    }

    // Quality gate
    const issues = qualityIssues(text, language);
    if (issues.length) {
      errors.push(`${id}:${issues.join(',')}`);
      continue;
    }

    validEntries.push(entry);
  }

  if (checkProgression) {
    errors.push(...checkFamilyProgression(validEntries));
  }

  if (errors.length) {
    return { valid: false, errors, validEntries };
  }
  return { valid: true, errors: [], validEntries };
}
