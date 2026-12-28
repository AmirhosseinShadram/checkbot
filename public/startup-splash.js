// Display the branding once per document load, independently of login and
// data loading. Slow/broken artwork must never delay opening the application.
export function startStartupSplash({ doc, win, onFinish = () => {} }) {
  const layer = doc.getElementById('startup-splash');
  const art = doc.getElementById('startup-splash-art');
  const fallback = doc.getElementById('startup-splash-text');
  let active = Boolean(layer && art && fallback && !doc.hidden);
  let timer;
  function showArt() {
    if (!active || !art.complete || !art.naturalWidth) return;
    art.hidden = false;
    fallback.hidden = true;
  }
  function finish() {
    if (!active) return;
    active = false;
    layer.hidden = true;
    win.clearTimeout(timer);
    art.removeEventListener('load', showArt);
    layer.removeEventListener('click', finish);
    doc.removeEventListener('keydown', finish, true);
    doc.removeEventListener('visibilitychange', visibility);
    onFinish();
  }
  function visibility() { if (doc.hidden) finish(); }
  if (active) {
    art.addEventListener('load', showArt);
    layer.addEventListener('click', finish);
    doc.addEventListener('keydown', finish, true);
    doc.addEventListener('visibilitychange', visibility);
    layer.hidden = false;
    showArt();
    timer = win.setTimeout(finish, 1500);
  }
  return { get active() { return active; } };
}
