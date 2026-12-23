// 두손 서비스 워커: 앱 화면을 빨리 열고, 푸시 알림을 보여 준다.
// API 응답은 저장하지 않는다(예약은 늘 서버에서 새로 읽는다).

const CACHE = "dooson-shell-v1";

self.addEventListener("install", () => {
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    (async () => {
      for (const key of await caches.keys()) if (key !== CACHE) await caches.delete(key);
      await self.clients.claim();
    })(),
  );
});

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;

  // 이름에 해시가 붙은 파일: 저장해 둔 것을 쓴다
  if (url.pathname.startsWith("/app/assets/")) {
    event.respondWith(
      caches.open(CACHE).then(async (cache) => {
        const hit = await cache.match(req);
        if (hit) return hit;
        const res = await fetch(req);
        if (res.ok) cache.put(req, res.clone());
        return res;
      }),
    );
    return;
  }

  // 앱 화면: 늘 새로 받되, 인터넷이 끊기면 마지막 화면을 보여 준다
  if (req.mode === "navigate" && url.pathname.startsWith("/app")) {
    event.respondWith(
      fetch(req)
        .then((res) => {
          if (res.ok) {
            const copy = res.clone();
            caches.open(CACHE).then((cache) => cache.put("/app/", copy));
          }
          return res;
        })
        .catch(async () => (await caches.match("/app/")) || Response.error()),
    );
  }
});

self.addEventListener("push", (event) => {
  let data = {};
  try {
    data = event.data ? event.data.json() : {};
  } catch {
    data = { title: "두손", body: event.data ? event.data.text() : "" };
  }
  event.waitUntil(
    (async () => {
      await self.registration.showNotification(data.title || "두손", {
        body: data.body || "",
        tag: data.tag,
        renotify: !!data.tag,
        data: { url: data.url || "/app/" },
        icon: "/app/icons/icon-192.png",
        badge: "/app/icons/badge-96.png",
        lang: "ko",
      });
      // 열려 있는 앱은 바로 새로 불러오게 한다
      const windows = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
      for (const w of windows) w.postMessage({ type: "sync" });
    })(),
  );
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const url = (event.notification.data && event.notification.data.url) || "/app/";
  event.waitUntil(
    (async () => {
      const windows = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
      for (const w of windows) {
        if (new URL(w.url).pathname.startsWith("/app")) {
          await w.focus();
          w.postMessage({ type: "open", url });
          return;
        }
      }
      await self.clients.openWindow(url);
    })(),
  );
});
