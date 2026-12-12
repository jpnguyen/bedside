// sw.js: offline support. Caches the app's own files (including the sound model) on install,
// then serves them from the cache. It never contacts any other site.

const VERSION = 'bedside-v0.1.21';
const FILES = [
  './',
  'index.html',
  'app.css',
  'manifest.webmanifest',
  'icons/icon-192.png',
  'icons/icon-512.png',
  'icons/apple-touch-icon.png',
  'icons/icon-512-maskable.png',
  'js/app.js',
  'js/pre-tf.js',
  'js/detector.js',
  'js/recorder.js',
  'js/capture-worklet.js',
  'js/night.js',
  'js/diagnose.js',
  'js/dsp.js',
  'js/db.js',
  'js/io.js',
  'js/stats.js',
  'js/sleep.js',
  'js/bands.js',
  'js/charts.js',
  'js/viewport.js',
  'vendor/tf.min.js',
  'model/yamnet/model.json',
  'model/yamnet/group1-shard1of4.bin',
  'model/yamnet/group1-shard2of4.bin',
  'model/yamnet/group1-shard3of4.bin',
  'model/yamnet/group1-shard4of4.bin',
  'model/yamnet/yamnet_class_map.csv',
];

self.addEventListener('install', (e) => {
  // cache: 'reload' skips the browser's HTTP cache, so a new version never installs stale copies
  e.waitUntil(caches.open(VERSION).then((c) => c.addAll(FILES.map((f) => new Request(f, { cache: 'reload' })))));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k.startsWith('bedside-') && k !== VERSION).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('message', (e) => {
  if (e.data === 'skipWaiting') self.skipWaiting();
});

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return; // never handle other sites
  if (url.pathname.includes('/tests/') || url.pathname.includes('/.private/')) return;
  // look only in this version's own cache, never in caches other pages on this origin may have made
  e.respondWith(
    caches.open(VERSION).then((c) => c.match(req, { ignoreSearch: true }).then((hit) => {
      if (hit) return hit;
      if (req.mode === 'navigate') return c.match('index.html').then((r) => r || fetch(req));
      return fetch(req);
    })),
  );
});
