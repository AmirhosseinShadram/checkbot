export function contactKey(name) {
  return name.normalize('NFKC').toLowerCase().replace(/[يى]/g, 'ی').replace(/ك/g, 'ک')
    .replace(/[\s\u200c]+/g, ' ').trim();
}

export function normalizeDigits(value) {
  return value.replace(/[۰-۹]/g, digit => String(digit.charCodeAt(0) - 1776))
    .replace(/[٠-٩]/g, digit => String(digit.charCodeAt(0) - 1632));
}

// Inputs are already normalized. Each typed word must begin a consecutive
// name word, so "ار" matches "محمد اردکانی" but never "سارا".
export function wordPrefixMatch(name, query) {
  if (!query) return true;
  const words = name.split(/[^\p{L}\p{N}\p{M}]+/u).filter(Boolean);
  const prefixes = query.split(/[^\p{L}\p{N}\p{M}]+/u).filter(Boolean);
  if (!prefixes.length) return false;
  return words.some((_, start) => prefixes.every((prefix, offset) => words[start + offset]?.startsWith(prefix)));
}
