const segmenter = new Intl.Segmenter(undefined, { granularity: 'grapheme' });

export function characters(text) {
  return Array.from(segmenter.segment(text), part => part.segment);
}

// Printable ASCII (0x20-0x7E) and CJK Unified Ideographs (0x4E00-0x9FFF) have
// Grapheme_Cluster_Break=Other, InCB=None, Extended_Pictographic=No under UAX #29,
// so a cut between two such code units is always a guaranteed grapheme boundary.
function isSafeBmp(code) {
  return (code >= 0x20 && code <= 0x7E) || (code >= 0x4E00 && code <= 0x9FFF);
}

function isSafePrefixCut(previous, value, offset) {
  if (offset === 0) return true;
  if (!isSafeBmp(previous.charCodeAt(offset - 1))) return false;
  if (offset < previous.length && !isSafeBmp(previous.charCodeAt(offset))) return false;
  if (offset < value.length && !isSafeBmp(value.charCodeAt(offset))) return false;
  return true;
}

function isSafeSuffixCut(previous, value, suffixLen) {
  if (suffixLen === 0) return true;
  const prevStart = previous.length - suffixLen;
  const valStart = value.length - suffixLen;
  if (!isSafeBmp(previous.charCodeAt(prevStart))) return false;
  if (prevStart > 0 && !isSafeBmp(previous.charCodeAt(prevStart - 1))) return false;
  if (valStart > 0 && !isSafeBmp(value.charCodeAt(valStart - 1))) return false;
  return true;
}

// Compare the native buffer rather than appending event.data. Both adapters
// must preserve selection replacements, cancellation and multi-codepoint text.
export function textEdit(previous, value, limit = Infinity, previousChars = null) {
  if (previous === value) {
    const before = Array.isArray(previousChars) ? previousChars : characters(previous);
    if (before.length <= limit) {
      return { before, after: before, start: before.length, oldEnd: before.length, newEnd: before.length, inserted: [], changed: false, truncated: false };
    }
    const after = before.slice(0, limit);
    return { before, after, start: limit, oldEnd: before.length, newEnd: limit, inserted: [], changed: true, truncated: true };
  }

  const minLen = Math.min(previous.length, value.length);
  let utf16Prefix = 0;
  while (utf16Prefix < minLen && previous.charCodeAt(utf16Prefix) === value.charCodeAt(utf16Prefix)) {
    utf16Prefix++;
  }
  let utf16Suffix = 0;
  const maxSuffix = minLen - utf16Prefix;
  while (utf16Suffix < maxSuffix
    && previous.charCodeAt(previous.length - 1 - utf16Suffix) === value.charCodeAt(value.length - 1 - utf16Suffix)) {
    utf16Suffix++;
  }

  let before;
  let prefixGraphemes = 0;
  let prefixUtf16 = 0;
  let suffixGraphemes = 0;
  let suffixUtf16 = 0;

  if (Array.isArray(previousChars)) {
    before = previousChars;
    if (before.length === previous.length) {
      prefixGraphemes = utf16Prefix;
      prefixUtf16 = utf16Prefix;
      suffixGraphemes = utf16Suffix;
      suffixUtf16 = utf16Suffix;
    } else {
      while (prefixGraphemes < before.length) {
        const len = before[prefixGraphemes].length;
        if (prefixUtf16 + len > utf16Prefix) break;
        prefixUtf16 += len;
        prefixGraphemes++;
      }
      const minSuffixStart = previous.length - utf16Suffix;
      while (before.length - suffixGraphemes > prefixGraphemes) {
        const len = before[before.length - 1 - suffixGraphemes].length;
        if (previous.length - suffixUtf16 - len < minSuffixStart) break;
        suffixUtf16 += len;
        suffixGraphemes++;
      }
    }
    while (prefixGraphemes > 0 && !isSafePrefixCut(previous, value, prefixUtf16)) {
      prefixGraphemes--;
      prefixUtf16 -= before[prefixGraphemes].length;
    }
    while (suffixGraphemes > 0 && !isSafeSuffixCut(previous, value, suffixUtf16)) {
      suffixGraphemes--;
      suffixUtf16 -= before[before.length - 1 - suffixGraphemes].length;
    }
  } else {
    prefixUtf16 = utf16Prefix;
    while (prefixUtf16 > 0 && !isSafePrefixCut(previous, value, prefixUtf16)) prefixUtf16--;
    suffixUtf16 = Math.min(utf16Suffix, minLen - prefixUtf16);
    while (suffixUtf16 > 0 && !isSafeSuffixCut(previous, value, suffixUtf16)) suffixUtf16--;

    const prefixChars = prefixUtf16 > 0 ? characters(previous.slice(0, prefixUtf16)) : [];
    const midBefore = prefixUtf16 < previous.length - suffixUtf16
      ? characters(previous.slice(prefixUtf16, previous.length - suffixUtf16)) : [];
    const suffixChars = suffixUtf16 > 0 ? characters(previous.slice(previous.length - suffixUtf16)) : [];
    prefixGraphemes = prefixChars.length;
    suffixGraphemes = suffixChars.length;
    before = prefixChars.length === 0 && suffixChars.length === 0
      ? midBefore
      : prefixChars.concat(midBefore, suffixChars);
  }

  if (prefixGraphemes >= limit) {
    const after = before.length === limit ? before : before.slice(0, limit);
    const truncated = value.length > prefixUtf16 || prefixGraphemes > limit;
    const changed = before.length !== after.length;
    return { before, after, start: after.length, oldEnd: before.length, newEnd: after.length, inserted: [], changed, truncated };
  }

  const midValueSlice = value.slice(prefixUtf16, value.length - suffixUtf16);
  const midAfter = midValueSlice.length > 0 ? characters(midValueSlice) : [];
  const totalAfterLen = prefixGraphemes + midAfter.length + suffixGraphemes;
  const truncated = totalAfterLen > limit;

  let after;
  let start = prefixGraphemes;
  let oldEnd;
  let newEnd;

  if (!truncated) {
    const prefixPart = prefixGraphemes === before.length ? before : before.slice(0, prefixGraphemes);
    const suffixPart = suffixGraphemes > 0 ? before.slice(before.length - suffixGraphemes) : [];
    if (midAfter.length === 0 && suffixPart.length === 0) {
      after = prefixPart;
    } else if (suffixPart.length === 0) {
      after = prefixPart.concat(midAfter);
    } else if (midAfter.length === 0) {
      after = prefixPart.concat(suffixPart);
    } else {
      after = prefixPart.concat(midAfter, suffixPart);
    }
    oldEnd = before.length - suffixGraphemes;
    newEnd = after.length - suffixGraphemes;
  } else {
    const keepMid = Math.min(midAfter.length, limit - prefixGraphemes);
    const keepSuffix = Math.max(0, limit - prefixGraphemes - keepMid);
    const prefixPart = before.slice(0, prefixGraphemes);
    const midPart = keepMid === midAfter.length ? midAfter : midAfter.slice(0, keepMid);
    const suffixPart = keepSuffix > 0
      ? before.slice(before.length - suffixGraphemes, before.length - suffixGraphemes + keepSuffix)
      : [];
    after = prefixPart.concat(midPart, suffixPart);
    oldEnd = before.length;
    newEnd = after.length;
  }

  while (start < oldEnd && start < newEnd && before[start] === after[start]) start++;
  while (oldEnd > start && newEnd > start && before[oldEnd - 1] === after[newEnd - 1]) { oldEnd--; newEnd--; }
  return { before, after, start, oldEnd, newEnd, inserted: after.slice(start, newEnd), changed: start !== oldEnd || start !== newEnd, truncated };
}

// Consuming a game word can clear the DOM buffer. Keep that reconciliation
// separate from scoring, and never rewrite the DOM during active composition.
export function createCommittedBuffer(commit) {
  let value = '';
  let composing = false;
  let trailing = null;
  function accept(element) {
    const source = element.value;
    if (value === source || !textEdit(value, source).changed) return;
    value = commit(source);
    if (element.value !== value) element.value = value;
    return { source, value };
  }
  return {
    get composing() { return composing; },
    begin() { composing = true; trailing = null; },
    end(element) {
      if (!composing) return;
      composing = false;
      trailing = accept(element) || null;
    },
    flush(element) {
      if (composing) return;
      value = commit(element.value);
      element.value = value;
      trailing = null;
    },
    input(element, event = {}) {
      if (composing || event.isComposing) { composing = true; return; }
      if (['insertFromPaste', 'insertFromDrop', 'insertFromYank'].includes(event.inputType)) { element.value = value; return; }
      if (trailing && /Composition/.test(event.inputType || '') && element.value === trailing.source) {
        element.value = value; trailing = null; return;
      }
      trailing = null;
      accept(element);
    },
  };
}
