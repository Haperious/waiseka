/*
 * Service worker for push notifications only. It has no fetch handler and caches
 * nothing, so it can't serve stale pages or keep financial data on the device.
 */

const DEFAULT_URL = '/dashboard'

self.addEventListener('install', () => self.skipWaiting())

self.addEventListener('push', (event) => {
  let data = {}
  try {
    data = event.data?.json() ?? {}
  } catch {
    // Unreadable message: still show something, since browsers require every push to be shown
  }

  event.waitUntil(
    self.registration.showNotification(data.title || 'WaiseKa', {
      body: data.body || 'You have a new notification.',
      icon: '/app-icons/icon-192.png',
      badge: '/app-icons/badge-96.png',
      // A new notification replaces an older one with the same tag
      tag: data.tag || '',
      // Alert again when it does; otherwise the new one is silent. Not allowed without a tag.
      renotify: !!data.tag,
      data: { url: data.url },
    }),
  )
})

/** The page to open. Only pages on this site, whatever the message says. */
function targetUrl(value) {
  try {
    const url = new URL(value || DEFAULT_URL, self.location.origin)
    if (url.origin === self.location.origin) return url.href
  } catch {
    // Not a valid link
  }
  return new URL(DEFAULT_URL, self.location.origin).href
}

self.addEventListener('notificationclick', (event) => {
  event.notification.close()
  const url = targetUrl(event.notification.data?.url)

  event.waitUntil((async () => {
    const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true })
    // Reuse a window already on that page, but never navigate another one: it could have an unsaved form
    const open = windows.find((w) => w.url === url)
    return open ? open.focus() : self.clients.openWindow(url)
  })())
})
