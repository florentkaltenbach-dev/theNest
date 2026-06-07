// hub/static/push-client.js
//
// Browser push subscription flow. Registers the service worker, requests
// permission, subscribes via the Push API using the server's VAPID public key,
// and syncs the subscription with the hub. Exposed as window.NestPush.

(function () {
  const token = () => localStorage.getItem('nest_token');
  const authHeaders = (extra) => Object.assign({ Authorization: 'Bearer ' + token() }, extra || {});

  function urlBase64ToUint8Array(base64) {
    const pad = '='.repeat((4 - (base64.length % 4)) % 4);
    const b = (base64 + pad).replace(/-/g, '+').replace(/_/g, '/');
    const raw = atob(b);
    const arr = new Uint8Array(raw.length);
    for (let i = 0; i < raw.length; i++) arr[i] = raw.charCodeAt(i);
    return arr;
  }

  function pushSupported() {
    return 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
  }

  async function currentSubscription() {
    if (!pushSupported()) return null;
    const reg = await navigator.serviceWorker.getRegistration('/push-sw.js');
    if (!reg) return null;
    return reg.pushManager.getSubscription();
  }

  async function subscribePush() {
    if (!pushSupported()) throw new Error('Push is not supported in this browser');
    const permission = await Notification.requestPermission();
    if (permission !== 'granted') throw new Error('Notification permission denied');

    const reg = await navigator.serviceWorker.register('/push-sw.js');
    await navigator.serviceWorker.ready;

    const cfg = await fetch('/api/push/config', { headers: authHeaders() }).then((r) => r.json());
    if (!cfg.configured || !cfg.publicKey) throw new Error('Server VAPID keys are not configured');

    const sub = await reg.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey: urlBase64ToUint8Array(cfg.publicKey),
    });
    await fetch('/api/push/subscribe', {
      method: 'POST',
      headers: authHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify(sub),
    });
    return sub;
  }

  async function unsubscribePush() {
    const sub = await currentSubscription();
    if (!sub) return false;
    await fetch('/api/push/subscribe', {
      method: 'DELETE',
      headers: authHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({ endpoint: sub.endpoint }),
    });
    await sub.unsubscribe();
    return true;
  }

  window.NestPush = { pushSupported, currentSubscription, subscribePush, unsubscribePush };
})();
