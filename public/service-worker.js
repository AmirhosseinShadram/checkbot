const offlinePage = `<!doctype html>
<html lang="fa" dir="rtl">
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>چک‌بات | اتصال برقرار نیست</title>
<style>
  body { margin: 0; min-height: 100dvh; display: grid; place-items: center;
    background: #101923; color: #e8eff7; font: 1rem/1.7 system-ui, sans-serif; }
  main { padding: 1.5rem; }
  a { color: #edcc91; }
</style>
<main>
  <h1>اتصال به چک‌بات برقرار نیست</h1>
  <p>اتصال اینترنت را بررسی کنید و دوباره تلاش کنید.</p>
  <a href="">تلاش دوباره</a>
</main>
</html>`;

self.addEventListener('install', event => event.waitUntil(self.skipWaiting()));
self.addEventListener('activate', event => event.waitUntil(self.clients.claim()));

self.addEventListener('fetch', event => {
  const request = event.request;
  if (request.method !== 'GET' || request.mode !== 'navigate'
      || new URL(request.url).origin !== self.location.origin) return;
  event.respondWith(fetch(request).catch(() => new Response(offlinePage, {
    status: 503,
    headers: {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-store',
    },
  })));
});
