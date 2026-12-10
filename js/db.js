// db.js: storage on this device (IndexedDB). Nothing here is sent anywhere.

const NAME = 'bedside';
const VERSION = 2; // 2: frames (per-moment scores, for re-scoring a night)
let dbp = null;

function open() {
  if (dbp) return dbp;
  dbp = new Promise((resolve, reject) => {
    const req = indexedDB.open(NAME, VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains('nights')) db.createObjectStore('nights', { keyPath: 'id' });
      if (!db.objectStoreNames.contains('clips')) {
        const s = db.createObjectStore('clips', { keyPath: 'id' });
        s.createIndex('night', 'nightId');
      }
      if (!db.objectStoreNames.contains('kv')) db.createObjectStore('kv');
      if (!db.objectStoreNames.contains('frames')) db.createObjectStore('frames', { keyPath: 'id' });
    };
    req.onsuccess = () => {
      const d = req.result;
      d.onversionchange = () => { d.close(); dbp = null; }; // a newer bedside needs to upgrade storage: let it
      resolve(d);
    };
    req.onerror = () => reject(req.error);
    req.onblocked = () => reject(new Error('Storage is blocked by another open copy of the app'));
  });
  return dbp;
}

function tx(store, mode, fn) {
  return open().then((db) => new Promise((resolve, reject) => {
    const t = db.transaction(store, mode);
    const s = t.objectStore(store);
    const p = Promise.resolve(fn(s));
    p.catch(() => {}); // errors surface through the transaction handlers below
    t.oncomplete = () => resolve(p);
    t.onerror = () => reject(t.error);
    t.onabort = () => reject(t.error || new Error('Storage transaction aborted'));
  }));
}

const req2p = (r) => new Promise((resolve, reject) => { r.onsuccess = () => resolve(r.result); r.onerror = () => reject(r.error); });

export const db = {
  async putNight(n) { return tx('nights', 'readwrite', (s) => req2p(s.put(n))); },
  async putNights(list) { return tx('nights', 'readwrite', (s) => Promise.all(list.map((n) => req2p(s.put(n))))); },
  async getNight(id) { return tx('nights', 'readonly', (s) => req2p(s.get(id))); },
  async allNights() {
    const all = await tx('nights', 'readonly', (s) => req2p(s.getAll()));
    return (all || []).sort((a, b) => b.start - a.start);
  },
  async deleteNight(id) {
    const clips = await this.clipsFor(id);
    await tx('clips', 'readwrite', (s) => Promise.all(clips.map((c) => req2p(s.delete(c.id)))));
    await tx('frames', 'readwrite', (s) => req2p(s.delete(id)));
    return tx('nights', 'readwrite', (s) => req2p(s.delete(id)));
  },
  async putFrames(f) { return tx('frames', 'readwrite', (s) => req2p(s.put(f))); },
  async putFramesList(list) { return tx('frames', 'readwrite', (s) => Promise.all(list.map((f) => req2p(s.put(f))))); },
  async getFrames(id) { return tx('frames', 'readonly', (s) => req2p(s.get(id))); },
  async frameIds() { return tx('frames', 'readonly', (s) => req2p(s.getAllKeys())).then((k) => k || []); },
  async allFrames() { return tx('frames', 'readonly', (s) => req2p(s.getAll())).then((l) => l || []); },
  async putClip(c) { return tx('clips', 'readwrite', (s) => req2p(s.put(c))); },
  async deleteClip(id) { return tx('clips', 'readwrite', (s) => req2p(s.delete(id))); },
  async clipsFor(nightId) {
    return tx('clips', 'readonly', (s) => req2p(s.index('night').getAll(nightId))).then((l) => (l || []).sort((a, b) => a.t - b.t));
  },
  async allClipMeta() {
    // id, nightId, t, size without loading audio into memory more than needed
    return tx('clips', 'readonly', (s) => req2p(s.getAll())).then((l) => (l || []).map((c) => ({ id: c.id, nightId: c.nightId, t: c.t, size: c.audio ? c.audio.size || c.audio.byteLength || 0 : 0 })));
  },
  async get(key, fallback = null) {
    const v = await tx('kv', 'readonly', (s) => req2p(s.get(key)));
    return v === undefined ? fallback : v;
  },
  async set(key, value) { return tx('kv', 'readwrite', (s) => req2p(s.put(value, key))); },
  async del(key) { return tx('kv', 'readwrite', (s) => req2p(s.delete(key))); },
  async clearAll() {
    for (const store of ['nights', 'clips', 'kv', 'frames']) await tx(store, 'readwrite', (s) => req2p(s.clear()));
  },
};
