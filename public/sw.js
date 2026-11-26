/* NAS Hotel Ops — service worker for lock-screen alerts (2026-11).
   Push only: it does not cache anything, so the app always loads fresh.
   Task alerts stay on screen with an Accept / Got it button (Android); a
   "taken" notice quietly replaces the alert once a colleague accepts. */
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', e => e.waitUntil(self.clients.claim()));
self.addEventListener('push', e => {
  let d = {};
  try{ d = e.data ? e.data.json() : {}; }catch(err){ d = { title: 'NAS Hotel Ops', body: e.data ? e.data.text() : '' }; }
  const isTask = !!d.taskId && !d.silent;
  const actions = !isTask ? [] : (d.kind === 'POOL' || d.multi) ? [{ action: 'accept', title: '✅ Accept' }] : [{ action: 'ok', title: '👍 Got it' }];
  e.waitUntil(self.registration.showNotification(d.title || 'NAS Hotel Ops', {
    body: d.body || '', tag: d.tag || undefined, renotify: !d.silent, silent: !!d.silent,
    icon: '/icons/icon-192.png', badge: '/icons/icon-192.png',
    vibrate: isTask ? [500, 200, 500, 200, 800] : [200, 100, 200, 100, 300],
    requireInteraction: isTask, actions, data: { url: d.url || '/', taskId: d.taskId || null }
  }));
});
self.addEventListener('notificationclick', e => {
  e.notification.close();
  const data = e.notification.data || {};
  const act = e.action === 'accept' || e.action === 'ok' ? e.action : '';
  const url = data.taskId ? '/?alert=' + data.taskId + (act ? '&do=' + act : '') : (data.url || '/');
  e.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(list => {
    for(const c of list){
      if('focus' in c){ if(data.taskId) c.postMessage({ type: 'task-alert', taskId: data.taskId, do: act }); return c.focus(); }
    }
    return self.clients.openWindow(url);
  }));
});
