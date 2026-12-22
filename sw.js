// 購物清單 PWA：混合型 Service Worker
// ・HTML（打開頁面）：網路優先，沒網路才用快取 → 有網路時永遠拿到最新版
// ・自己的靜態檔（manifest、圖示）：快取優先，改版時靠 VERSION 換新
// ・只處理本網站自己的檔案；外部網域（Google 廣告 googlesyndication、doubleclick、
//   googletagservices、adservice.google.* 等）完全不攔截、不快取，直接交給瀏覽器
//
// ★ 每次改版（改了 index.html、圖示、manifest 或本檔）都要把 VERSION 加 1
const VERSION = 10;
const PREFIX = "shopping-list-";
const CACHE = PREFIX + "v" + VERSION;
// 庫存摘要（網頁寫入，給背景提醒讀）：不是畫面檔案，改版時不能刪
const DATA = PREFIX + "data";

// 只快取這幾個自己的檔案
const FILES = ["./", "./index.html", "./manifest.webmanifest", "./icon-192.png", "./icon-512.png"];
const OWN = new Set(FILES.map(f => new URL(f, self.location).href));

self.addEventListener("install", e => {
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(FILES)).catch(() => {}));
  self.skipWaiting();
});

// 刪掉舊版快取（只刪自己前綴的，不碰別人的，也不刪庫存摘要）
self.addEventListener("activate", e => {
  e.waitUntil(
    caches.keys()
      .then(keys => Promise.all(keys.filter(k => k.startsWith(PREFIX) && k !== CACHE && k !== DATA).map(k => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener("fetch", e => {
  const req = e.request;
  if (req.method !== "GET") return;

  const url = new URL(req.url);
  // 外部網域一律不處理（不呼叫 respondWith，瀏覽器照常直接連線）
  if (url.origin !== self.location.origin) return;

  const isPage = req.mode === "navigate" || (req.headers.get("accept") || "").includes("text/html");

  if (isPage) {
    // HTML：網路優先，成功就更新快取；沒網路才用快取
    e.respondWith(
      fetch(req)
        .then(res => {
          if (res && res.ok && res.type === "basic") {
            const copy = res.clone();
            caches.open(CACHE).then(c => c.put("./index.html", copy));
          }
          return res;
        })
        .catch(() => caches.match("./index.html").then(r => r || caches.match("./")))
    );
    return;
  }

  // 自己的靜態檔（不含查詢字串比對）：快取優先，沒有才上網抓
  const key = url.origin + url.pathname;
  if (!OWN.has(key)) return; // 其他同網域檔案（例如 ads.txt、robots.txt）不攔截、不快取

  e.respondWith(
    caches.match(key).then(hit => hit || fetch(req).then(res => {
      if (res && res.ok && res.type === "basic") {
        const copy = res.clone();
        caches.open(CACHE).then(c => c.put(key, copy));
      }
      return res;
    }))
  );
});

// ===== 庫存提醒（App 沒開時，瀏覽器偶爾會在背景叫醒這裡）=====
const DAY = 86400000;
async function dueNow() {
  try {
    const c = await caches.open(DATA), res = await c.match("./__stock.json");
    if (!res) return null;
    const d = await res.json(), now = Date.now();
    const due = d.stock.map(s => { const r = Math.max(0, s.base.r - (now - s.base.at) / (s.days * DAY)); return { name: s.name, r, left: r * s.days }; })
      .filter(x => x.r <= 0.001 || x.left <= d.warn);
    return { due, notify: d.notify };
  } catch (_) { return null; }
}
self.addEventListener("periodicsync", e => {
  if (e.tag !== "restock") return;
  e.waitUntil((async () => {
    const x = await dueNow(); if (!x || !x.notify) return;
    const android = /Android/i.test(self.navigator.userAgent);
    if (!android && self.navigator.setAppBadge) { try { x.due.length ? await self.navigator.setAppBadge(x.due.length) : await self.navigator.clearAppBadge(); } catch (_) {} return; }
    const old = await self.registration.getNotifications({ tag: "restock" }); old.forEach(n => n.close());
    if (x.due.length) await self.registration.showNotification("該補貨了 · " + x.due.length + " 項", {
      body: x.due.map(d => d.name + (d.r <= 0.001 ? "（沒了）" : "（約剩 " + Math.max(1, Math.ceil(d.left)) + " 天）")).join("、"),
      tag: "restock", icon: "icon-192.png", badge: "icon-192.png", silent: true,
    });
  })());
});
self.addEventListener("notificationclick", e => {
  e.notification.close();
  e.waitUntil(self.clients.matchAll({ type: "window", includeUncontrolled: true }).then(list => {
    for (const c of list) if ("focus" in c) return c.focus();
    return self.clients.openWindow("./");
  }));
});
