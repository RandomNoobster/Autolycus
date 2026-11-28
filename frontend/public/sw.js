/*
 * Autolycus service worker: shows beige reminder notifications delivered by browser push.
 *
 * Deliberately minimal: no fetch handler and no caching, so pages load exactly as they
 * would without a worker. Payloads use the Declarative Web Push shape:
 * { web_push: 8030, notification: { title, body, navigate, tag, timestamp, requireInteraction }, autolycus: { kind, nationId } }
 */

const FALLBACK_TITLE = 'Autolycus reminder';
const FALLBACK_PATH = '/reminders';

self.addEventListener('install', (event) => {
  event.waitUntil(self.skipWaiting());
});

self.addEventListener('activate', (event) => {
  event.waitUntil(self.clients.claim());
});

function readPayload(data) {
  if (!data) return {};
  try {
    const parsed = data.json();
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch (err) {
    try {
      const text = data.text();
      return text ? { notification: { body: text } } : {};
    } catch (err2) {
      return {};
    }
  }
}

/** Resolve where a click should go. Only http(s) URLs are opened. */
function resolveUrl(raw) {
  try {
    const url = new URL(typeof raw === 'string' && raw ? raw : FALLBACK_PATH, self.location.origin);
    if (url.protocol === 'https:' || url.protocol === 'http:') return url.href;
  } catch (err) {
    // Fall back to the reminders page below.
  }
  return new URL(FALLBACK_PATH, self.location.origin).href;
}

self.addEventListener('push', (event) => {
  const payload = readPayload(event.data);
  const notification =
    payload.notification && typeof payload.notification === 'object' ? payload.notification : {};
  const title =
    typeof notification.title === 'string' && notification.title.trim()
      ? notification.title
      : FALLBACK_TITLE;
  const body = typeof notification.body === 'string' ? notification.body : '';
  const url = resolveUrl(notification.navigate);
  const tag = typeof notification.tag === 'string' && notification.tag ? notification.tag : undefined;

  const options = {
    body,
    icon: '/assets/icon.png',
    data: { url },
    requireInteraction: notification.requireInteraction === true,
  };
  if (tag) {
    options.tag = tag;
    // A later reminder for the same nation replaces the earlier one; alert again instead of updating silently.
    options.renotify = true;
  }
  if (typeof notification.timestamp === 'number' && Number.isFinite(notification.timestamp)) {
    options.timestamp = notification.timestamp;
  }

  // Every push must show a notification, so retry with minimal options if the full set is rejected.
  event.waitUntil(
    self.registration
      .showNotification(title, options)
      .catch(() => self.registration.showNotification(title, { body, data: { url } }))
  );
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const url = resolveUrl(event.notification.data && event.notification.data.url);

  event.waitUntil(
    (async () => {
      const target = new URL(url);
      if (target.origin === self.location.origin) {
        // Reuse a tab that already shows this page; never navigate another Autolycus tab away
        // from what the user has open there.
        const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
        const existing = windows.find((client) => client.url === url);
        if (existing) {
          try {
            await existing.focus();
            return;
          } catch (err) {
            // The window can't be focused: open a new one.
          }
        }
      }
      if (self.clients.openWindow) {
        await self.clients.openWindow(url);
      }
    })()
  );
});

/** Device id used by the API: the first 32 hex characters of SHA-256(endpoint) (same as lib/push.ts). */
async function endpointId(endpoint) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(endpoint));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0'))
    .join('')
    .slice(0, 32);
}

/*
 * The browser replaced or dropped this browser's subscription (Firefox does this when it rotates
 * one). Register the replacement under the same device label and remove the old record, so
 * reminders keep reaching this browser. Best-effort: if it fails, the server drops the old
 * endpoint once its push service reports it gone, and the Reminders page offers Enable again.
 */
self.addEventListener('pushsubscriptionchange', (event) => {
  event.waitUntil(
    (async () => {
      const oldSubscription = event.oldSubscription || null;
      let newSubscription = event.newSubscription || null;
      if (!newSubscription && oldSubscription && oldSubscription.options) {
        newSubscription = await self.registration.pushManager.subscribe(oldSubscription.options);
      }
      if (!newSubscription) return;

      const oldId = oldSubscription ? await endpointId(oldSubscription.endpoint) : null;
      const newId = await endpointId(newSubscription.endpoint);
      let label;
      let keyId;
      try {
        const res = await fetch('/api/push/subscriptions', { credentials: 'same-origin' });
        if (res.ok) {
          const body = await res.json();
          keyId = typeof body.keyId === 'string' ? body.keyId : undefined;
          const known = Array.isArray(body.devices) ? body.devices : [];
          const old = oldId ? known.find((device) => device && device.id === oldId) : null;
          // Not signed in, or this browser wasn't registered for this account: leave it alone.
          if (oldId && !old) return;
          label = old && typeof old.label === 'string' ? old.label : undefined;
        } else {
          return;
        }
      } catch (err) {
        return;
      }

      const keys = newSubscription.toJSON().keys || {};
      const registered = await fetch('/api/push/subscriptions', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          endpoint: newSubscription.endpoint,
          keys: { p256dh: keys.p256dh, auth: keys.auth },
          ...(keyId ? { keyId } : {}),
          ...(label ? { label } : {}),
          enableChannel: false,
        }),
      });
      if (registered.ok && oldId && oldId !== newId) {
        await fetch(`/api/push/subscriptions/${oldId}`, { method: 'DELETE', credentials: 'same-origin' });
      }
    })().catch(() => undefined)
  );
});
