export function contactKey(name) {
  return name.normalize('NFKC').toLowerCase().replace(/[يى]/g, 'ی').replace(/ك/g, 'ک')
    .replace(/[\s\u200c]+/g, ' ').trim();
}
