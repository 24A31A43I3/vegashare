/* ============================================================
   VegaShare Service Worker — PWA + Web Share Target Handler
   Intercepts POST /share-target from Android/mobile share sheets
   (e.g., WhatsApp) and stores shared files/text in IndexedDB
   before redirecting to the upload section.
   ============================================================ */
"use strict";

const CACHE_NAME = "vegashare-shell-v3";
const SHELL_ASSETS = [
  "/",
  "/index.html",
  "/style.css",
  "/js/script.js",
  "/manifest.json",
  "/icons/icon-192.png",
  "/icons/icon-512.png"
];

const SHARE_DB_NAME = "vegashare-share-db";
const SHARE_DB_VERSION = 1;
const SHARE_STORE_NAME = "shared";
const SHARE_KEY = "latest";

function openShareDb() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(SHARE_DB_NAME, SHARE_DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(SHARE_STORE_NAME)) {
        db.createObjectStore(SHARE_STORE_NAME);
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function saveSharedPayload(payload) {
  const db = await openShareDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(SHARE_STORE_NAME, "readwrite");
    tx.objectStore(SHARE_STORE_NAME).put(payload, SHARE_KEY);
    tx.oncomplete = () => {
      db.close();
      resolve();
    };
    tx.onerror = () => {
      db.close();
      reject(tx.error);
    };
  });
}

async function handleShareTarget(request) {
  try {
    const formData = await request.formData();
    const rawFiles = formData.getAll("files");
    const files = rawFiles.filter(
      (item) =>
        item &&
        typeof item !== "string" &&
        typeof item.arrayBuffer === "function" &&
        item.size > 0
    );

    const title = (formData.get("title") || "").toString().trim();
    const text = (formData.get("text") || "").toString().trim();
    const url = (formData.get("url") || "").toString().trim();

    // Serialize File entries cleanly for maximum IndexedDB compatibility
    const storedFiles = await Promise.all(
      files.map(async (f) => ({
        name: f.name || "shared-file",
        type: f.type || "application/octet-stream",
        lastModified: f.lastModified || Date.now(),
        buffer: await f.arrayBuffer()
      }))
    );

    await saveSharedPayload({
      files: storedFiles,
      title,
      text,
      url,
      timestamp: Date.now()
    });

    return Response.redirect("/?shared=1#upload", 303);
  } catch (err) {
    console.error("[SW] Share target error:", err);
    return Response.redirect("/?shared=1&share_error=1#upload", 303);
  }
}

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => {
      return cache.addAll(SHELL_ASSETS).catch((err) => {
        console.warn("[SW] Some shell assets failed to pre-cache:", err);
      });
    })
  );
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(
        keys
          .filter((key) => key !== CACHE_NAME)
          .map((key) => caches.delete(key))
      )
    )
  );
  self.clients.claim();
});

self.addEventListener("fetch", (event) => {
  const url = new URL(event.request.url);

  // Intercept Web Share Target POST from mobile OS share sheet
  if (
    event.request.method === "POST" &&
    url.origin === self.location.origin &&
    url.pathname === "/share-target"
  ) {
    event.respondWith(handleShareTarget(event.request));
    return;
  }

  // Only handle same-origin GET requests (skip API & third-party scripts/ads)
  if (
    event.request.method !== "GET" ||
    url.origin !== self.location.origin ||
    url.pathname.startsWith("/api/")
  ) {
    return;
  }

  // Network-first with cache fallback for freshness + offline support
  event.respondWith(
    fetch(event.request)
      .then((response) => {
        if (response && response.status === 200 && response.type === "basic") {
          const clone = response.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put(event.request, clone));
        }
        return response;
      })
      .catch(() => caches.match(event.request))
  );
});
