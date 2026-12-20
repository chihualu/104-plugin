self.addEventListener('install', event => event.waitUntil(self.skipWaiting()));
self.addEventListener('activate', event => event.waitUntil(self.clients.claim()));
self.addEventListener('push', event => {
  const { body, page, taskId, tag } = event.data.json();
  event.waitUntil(self.registration.showNotification('104 小幫手', {
    body, icon: '/ehr-192.png', tag, data: { page, taskId }
  }));
});
self.addEventListener('notificationclick', event => {
  event.notification.close();
  const data = event.notification.data || {};
  const page = ['settings','schedule','audit','inbox'].includes(data.page) ? data.page : 'dashboard';
  const query = page === 'schedule' && Number.isInteger(data.taskId) ? '?task=' + data.taskId : '';
  event.waitUntil(self.clients.openWindow('/' + query + '#' + page));
});
self.addEventListener('fetch', event => {
  const request = event.request;
  const url = new URL(request.url);
  if (request.mode !== 'navigate' || url.origin !== self.location.origin || url.pathname !== '/') return;
  event.respondWith(fetch(request).catch(() => new Response(
    '<!doctype html><html lang="zh-Hant"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>目前離線</title><main style="padding:32px;font:18px system-ui"><h2>目前離線</h2><p>請確認網路後再查看出勤和預約狀態。</p><a href="/">重新連線</a></main></html>',
    { headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' } }
  )));
});
