// Keeps the app's own files on the phone so it opens without a connection, and shows the
// notifications Luca switched on. It never touches requests to GitHub: the list always comes
// straight from there.
const CACHE = "stardate-shell-v14";
const SHELL = ["./", "index.html", "style.css", "look.js", "dates.js", "icons.js", "app.js", "manifest.webmanifest",
               "icon-180.png", "icon-192.png"];

self.addEventListener("install", (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener("activate", (e) => {
  e.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener("fetch", (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== "GET" || url.origin !== self.location.origin) return;
  // Newest version when online, the saved copy when not.
  const saved = () => caches.match(e.request, { ignoreSearch: true }).then((r) => r || caches.match("index.html"));
  const live = fetch(e.request).then((r) => {
    if (r.ok) {
      const copy = r.clone();
      caches.open(CACHE).then((c) => c.put(e.request, copy));
    }
    return r;
  });
  // A weak signal must not leave a blank screen: after 3 seconds, open the saved copy if there is one.
  const slow = new Promise((done) => setTimeout(done, 3000)).then(saved).then((r) => r || live);
  e.respondWith(Promise.race([live, slow]).catch(saved));
});

// A notification carries a short title and line, nothing else. Every push shows one (iOS requires it).
self.addEventListener("push", (e) => {
  let data = {};
  try { data = e.data ? e.data.json() : {}; } catch (err) { data = {}; }
  const title = String(data.title || "Stardate").slice(0, 60);
  const body = String(data.body || "Something new needs you.").slice(0, 300);
  const jobs = [self.registration.showNotification(title, { body: body, icon: "icon-192.png", badge: "icon-192.png" })];
  // The number on the icon, and a nudge to the app if it is open so the list reloads at once.
  if (typeof data.count === "number" && self.navigator && self.navigator.setAppBadge) jobs.push((data.count ? self.navigator.setAppBadge(data.count) : self.navigator.clearAppBadge()).catch(() => {}));
  jobs.push(self.clients.matchAll({ type: "window", includeUncontrolled: true }).then((list) => list.forEach((cl) => cl.postMessage("refresh"))));
  e.waitUntil(Promise.all(jobs));
});

self.addEventListener("notificationclick", (e) => {
  e.notification.close();
  e.waitUntil(
    self.clients.matchAll({ type: "window", includeUncontrolled: true }).then((list) => {
      for (const c of list) if ("focus" in c) return c.focus();
      return self.clients.openWindow("./");
    })
  );
});
