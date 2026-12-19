/**
 * Rule-based vague cooking phrase detector for Andaaz Se.
 *
 * Kept intentionally separate from React components so it can later be
 * enhanced or replaced by an AI-based detection service returning the same
 * VaguePhraseMatch[] structure:
 *   {
 *     phrase: string,       // Exact substring from original text
 *     ruleId: string,       // Rule identifier
 *     language: 'hi' | 'en',
 *     category: 'quantity' | 'doneness' | 'technique',
 *     start: number,        // Inclusive char index in original text
 *     end: number,          // Exclusive char index in original text
 *   }
 *
 * IMPORTANT: Never mutates, translates, or rewrites the original transcript.
 */

const DEVANAGARI_CHAR_RE = /[\u0900-\u097F]/;
const ASCII_WORD_CHAR_RE = /[A-Za-z0-9_]/;

/**
 * Extensible catalog of vague cooking phrases in Hindi and English.
 * Longer phrases are prioritized automatically during matching so compound
 * phrases (e.g. "थोड़ा पानी डालें", "add a little water") match as a single unit.
 */
export const DEFAULT_VAGUE_PHRASE_RULES = [
  // Hindi — strictly "thoda sa"-style vague quantity words only
  { id: 'hi-jarurat-ke-hisab-se', phrase: 'जरूरत के हिसाब से', language: 'hi', category: 'quantity' },
  { id: 'hi-zarurat-ke-hisab-se', phrase: 'ज़रूरत के हिसाब से', language: 'hi', category: 'quantity' },
  { id: 'hi-swadanusar', phrase: 'स्वादानुसार', language: 'hi', category: 'quantity' },
  { id: 'hi-swad-ke-anusar', phrase: 'स्वाद के अनुसार', language: 'hi', category: 'quantity' },
  { id: 'hi-andaaz-se', phrase: 'अंदाज़ से', language: 'hi', category: 'quantity' },
  { id: 'hi-andaz-se', phrase: 'अंदाज से', language: 'hi', category: 'quantity' },
  { id: 'hi-chutki-bhar', phrase: 'चुटकी भर', language: 'hi', category: 'quantity' },
  { id: 'hi-mutthi-bhar', phrase: 'मुट्ठी भर', language: 'hi', category: 'quantity' },
  { id: 'hi-itna-sa', phrase: 'इतना सा', language: 'hi', category: 'quantity' },
  { id: 'hi-itni-si', phrase: 'इतनी सी', language: 'hi', category: 'quantity' },
  { id: 'hi-thoda-sa', phrase: 'थोड़ा सा', language: 'hi', category: 'quantity' },
  { id: 'hi-thoda-sa-alt', phrase: 'थोडा सा', language: 'hi', category: 'quantity' },
  { id: 'hi-thodi-si', phrase: 'थोड़ी सी', language: 'hi', category: 'quantity' },
  { id: 'hi-thodi-si-alt', phrase: 'थोडी सी', language: 'hi', category: 'quantity' },
  { id: 'hi-thode-se', phrase: 'थोड़े से', language: 'hi', category: 'quantity' },
  { id: 'hi-thoda', phrase: 'थोड़ा', language: 'hi', category: 'quantity' },
  { id: 'hi-thodi', phrase: 'थोड़ी', language: 'hi', category: 'quantity' },
  { id: 'hi-zara-sa', phrase: 'ज़रा सा', language: 'hi', category: 'quantity' },
  { id: 'hi-jara-sa', phrase: 'जरा सा', language: 'hi', category: 'quantity' },
  { id: 'hi-zara-si', phrase: 'ज़रा सी', language: 'hi', category: 'quantity' },
  { id: 'hi-jara-si', phrase: 'जरा सी', language: 'hi', category: 'quantity' },

  // Hindi — visual before/after color, roasting & doneness cues
  { id: 'hi-achhe-se-bhunein', phrase: 'अच्छे से भूनें', language: 'hi', category: 'technique' },
  { id: 'hi-achhe-se-bhun', phrase: 'अच्छे से भून', language: 'hi', category: 'technique' },
  { id: 'hi-pakne-tak', phrase: 'पकने तक', language: 'hi', category: 'doneness' },
  { id: 'hi-sunahara-hone-tak', phrase: 'सुनहरा होने तक', language: 'hi', category: 'doneness' },

  // Hinglish & English — vague quantity & visual doneness cues
  { id: 'en-thoda-sa', phrase: 'thoda sa', language: 'en', category: 'quantity' },
  { id: 'en-thodi-si', phrase: 'thodi si', language: 'en', category: 'quantity' },
  { id: 'en-zara-sa', phrase: 'zara sa', language: 'en', category: 'quantity' },
  { id: 'en-itna-sa', phrase: 'itna sa', language: 'en', category: 'quantity' },
  { id: 'en-a-little-bit', phrase: 'a little bit', language: 'en', category: 'quantity' },
  { id: 'en-a-little', phrase: 'a little', language: 'en', category: 'quantity' },
  { id: 'en-a-bit', phrase: 'a bit', language: 'en', category: 'quantity' },
  { id: 'en-a-pinch', phrase: 'a pinch', language: 'en', category: 'quantity' },
  { id: 'en-this-much', phrase: 'this much', language: 'en', category: 'quantity' },
  { id: 'en-some-amount', phrase: 'some amount', language: 'en', category: 'quantity' },
  { id: 'en-as-required', phrase: 'as required', language: 'en', category: 'quantity' },
  { id: 'en-as-needed', phrase: 'as needed', language: 'en', category: 'quantity' },
  { id: 'en-to-taste', phrase: 'to taste', language: 'en', category: 'quantity' },
  { id: 'en-cook-until-done', phrase: 'cook until done', language: 'en', category: 'doneness' },
  { id: 'en-fry-well', phrase: 'fry well', language: 'en', category: 'technique' },
];

function isWordBoundary(text, start, end, language) {
  const prevChar = start > 0 ? text[start - 1] : '';
  const nextChar = end < text.length ? text[end] : '';

  if (language === 'hi') {
    const prevIsWord = prevChar ? DEVANAGARI_CHAR_RE.test(prevChar) : false;
    const nextIsWord = nextChar ? DEVANAGARI_CHAR_RE.test(nextChar) : false;
    return !prevIsWord && !nextIsWord;
  }

  const prevIsWord = prevChar ? ASCII_WORD_CHAR_RE.test(prevChar) : false;
  const nextIsWord = nextChar ? ASCII_WORD_CHAR_RE.test(nextChar) : false;
  return !prevIsWord && !nextIsWord;
}

function overlapsExisting(start, end, occupiedRanges) {
  for (const range of occupiedRanges) {
    if (start < range.end && end > range.start) {
      return true;
    }
  }
  return false;
}

/**
 * Normalizes text to Unicode NFD while tracking exact original character
 * offsets so precomposed Devanagari characters (e.g. ड़ U+095C, ज़ U+095B)
 * match decomposed forms (ड + ़, ज + ़) without ever mutating the original text.
 */
function normalizeWithIndexMap(text) {
  let normalized = '';
  const mapStart = [];
  const mapEnd = [];

  for (let i = 0; i < text.length; i += 1) {
    const normPart = text[i].normalize('NFD');
    for (let j = 0; j < normPart.length; j += 1) {
      normalized += normPart[j];
      mapStart.push(i);
      mapEnd.push(i + 1);
    }
  }

  return { normalized, mapStart, mapEnd };
}

/**
 * Detects vague cooking phrases in a transcript sentence without modifying text.
 * Returns non-overlapping matches sorted by their start offset.
 */
export function detectVaguePhrases(
  text,
  { rules = DEFAULT_VAGUE_PHRASE_RULES } = {}
) {
  if (!text || typeof text !== 'string') return [];

  const { normalized, mapStart, mapEnd } = normalizeWithIndexMap(text);
  const lowerNormalized = normalized.toLowerCase();

  // Longest normalized phrases first so compound expressions win over shorter substrings
  const sortedRules = [...rules]
    .map((rule) => ({
      ...rule,
      normalizedPhrase: rule.phrase.normalize('NFD'),
    }))
    .sort((a, b) => b.normalizedPhrase.length - a.normalizedPhrase.length);

  const occupiedRanges = [];
  const matches = [];

  for (const rule of sortedRules) {
    const needle =
      rule.language === 'en'
        ? rule.normalizedPhrase.toLowerCase()
        : rule.normalizedPhrase;
    const haystack = rule.language === 'en' ? lowerNormalized : normalized;

    let searchFrom = 0;
    while (searchFrom < haystack.length) {
      const idx = haystack.indexOf(needle, searchFrom);
      if (idx === -1) break;

      const normStart = idx;
      const normEnd = idx + needle.length;
      const start = mapStart[normStart];
      const end = mapEnd[normEnd - 1];

      if (
        isWordBoundary(text, start, end, rule.language) &&
        !overlapsExisting(start, end, occupiedRanges)
      ) {
        occupiedRanges.push({ start, end });
        matches.push({
          phrase: text.slice(start, end), // Exact original slice preserved
          ruleId: rule.id,
          language: rule.language,
          category: rule.category,
          start,
          end,
        });
      }

      searchFrom = normEnd;
    }
  }

  return matches.sort((a, b) => a.start - b.start);
}

/**
 * Splits original text into plain-text and vague-phrase tokens.
 * Concatenating all token `.text` values reproduces the exact original string.
 */
export function splitTextWithVaguePhrases(text, matches) {
  if (!text) return [];
  if (!matches || matches.length === 0) {
    return [{ type: 'text', text }];
  }

  const tokens = [];
  let cursor = 0;

  for (const match of matches) {
    if (match.start > cursor) {
      tokens.push({
        type: 'text',
        text: text.slice(cursor, match.start),
      });
    }
    tokens.push({
      type: 'phrase',
      text: text.slice(match.start, match.end),
      match,
    });
    cursor = match.end;
  }

  if (cursor < text.length) {
    tokens.push({
      type: 'text',
      text: text.slice(cursor),
    });
  }

  return tokens;
}

/**
 * Generates a stable key for a specific phrase occurrence inside a transcript segment.
 */
export function getClarificationKey(segmentId, match) {
  return `${segmentId}:${match.start}-${match.end}`;
}

/**
 * Builds a friendly clarification question and input placeholder.
 */
export function buildClarificationPrompt(match, cookName = 'Dadi') {
  const displayCook = cookName?.trim() || 'Dadi';
  const question = `What does ${displayCook} mean by "${match.phrase}"?`;

  let placeholder = 'e.g., 2 tablespoons';
  if (match.category === 'doneness') {
    placeholder = 'e.g., 10–12 minutes until soft and aromatic';
  } else if (match.category === 'technique') {
    placeholder = 'e.g., sauté on medium heat for 4–5 minutes until golden';
  }

  return { question, placeholder };
}
