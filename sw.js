const base = new URL("./", self.location.href);
const prefix = "fieldnotes-shell:" + encodeURIComponent(base.pathname) + ":";
const CACHE = prefix + "205106fbbebc6da4";
const files = [
  "index.html", "app.js", "shared.js", "store.js", "runtime.js", "deployment.js",
  "style.css", "capture.js", "capture-review.js", "gallery.js", "capture.css",
  "photo-markup.js", "photo-markup.css",
  "desk.css", "mobile-notes.css", "records.css", "agent-requests.js", "icons.js", "records-view.js",
  "manifest.webmanifest", "icon-192.png", "icon-512.png",
  "fonts/Pretendard-Regular.subset.woff2",
  "fonts/Pretendard-Medium.subset.woff2",
  "fonts/Pretendard-SemiBold.subset.woff2",
  "fonts/Pretendard-Bold.subset.woff2",
  "fonts/OFL.txt",
];
const shell = new Set(files.map((file) => new URL(file, base).pathname));
const pages = new Map([
  [base.pathname, "index.html"],
  [base.pathname + "index.html", "index.html"],
  // The address of the former separate PC screen opens the same app.
  [base.pathname + "viewer", "index.html"],
]);
self.addEventListener("install", (event) => {
  event.waitUntil(
    caches
      .open(CACHE)
      .then((cache) =>
        cache.addAll([...shell].map((url) => new Request(url, { cache: "reload" }))),
      ),
  );
});
self.addEventListener("activate", (event) => {
  event.waitUntil(
    (async () => {
      for (const name of await caches.keys())
        if ((name.startsWith(prefix) && name !== CACHE) ||
            (base.pathname === "/" && name === "fieldnotes-shell-v1"))
          await caches.delete(name);
      await self.clients.claim();
    })(),
  );
});
// The page asks for this once the user agrees to switch to the new version.
self.addEventListener("message", (event) => {
  if (event.data === "activate") self.skipWaiting();
});
self.addEventListener("fetch", (event) => {
  const req = event.request,
    url = new URL(req.url);
  if (
    req.method !== "GET" ||
    url.origin !== base.origin
  )
    return;
  const page = req.mode === "navigate" && pages.get(url.pathname);
  const resource = page ? base.pathname + page : url.pathname;
  if (!shell.has(resource)) return;
  event.respondWith(
    caches.open(CACHE)
      .then((cache) => cache.match(resource))
      .then((cached) => cached || fetch(req)),
  );
});
