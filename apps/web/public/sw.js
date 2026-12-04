/* eslint-disable no-restricted-globals */

/**
 * Why: Handle native desktop notification clicks via the Service Worker so clicking a Windows notification focuses or opens the exact LCSP Assessment deep link.
 * How: Closes the clicked notification, inspects open same-origin WindowClients, navigates and focuses an existing client when present, or opens a new window.
 * Invariant: Only navigates to validated same-origin relative paths (`/...` and never `//...`) to prevent open redirects.
 */

self.addEventListener("install", (event) => {
  event.waitUntil(self.skipWaiting());
});

self.addEventListener("activate", (event) => {
  event.waitUntil(self.clients.claim());
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();

  const rawPath =
    event.notification &&
    event.notification.data &&
    typeof event.notification.data.url === "string"
      ? event.notification.data.url
      : "/workspace";

  // Enforce relative same-origin path only.
  const safePath =
    rawPath.startsWith("/") && !rawPath.startsWith("//")
      ? rawPath
      : "/workspace";
  const targetUrl = new URL(safePath, self.location.origin).href;

  event.waitUntil(
    self.clients
      .matchAll({ type: "window", includeUncontrolled: true })
      .then(async (clientList) => {
        for (const client of clientList) {
          if (!client.url.startsWith(self.location.origin)) {
            continue;
          }
          if (typeof client.navigate === "function") {
            try {
              await client.navigate(targetUrl);
            } catch {
              // Some browser environments reject navigate() on unfocused clients; focus still surfaces LCSP.
            }
          }
          if (typeof client.focus === "function") {
            return client.focus();
          }
          return client;
        }
        return self.clients.openWindow(targetUrl);
      }),
  );
});
