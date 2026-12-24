/* GNSS CORS SensorMap Tool Kit - local imported-layer storage.
 * Metadata and data are separate records so style updates stay small.
 * The legacy slim store is retained only for compatible removal/clearing;
 * imported data is never sent to source pages.
 */
(function (root, factory) {
  'use strict';
  var api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  (root.__ksa = root.__ksa || {}).layerdb = api;
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  var DB_NAME = 'ksa-cors-layers', VERSION = 1, STORES = ['meta', 'data', 'slim'], dbPromise = null;
  var BIG = ['lons', 'lats', 'rows', 'features', 'pointCoordinates'];

  function open() {
    if (dbPromise) return dbPromise;
    dbPromise = new Promise(function (resolve, reject) {
      var req;
      try { req = indexedDB.open(DB_NAME, VERSION); } catch (e) { dbPromise = null; reject(e); return; }
      req.onupgradeneeded = function () {
        var db = req.result;
        STORES.forEach(function (s) { if (!db.objectStoreNames.contains(s)) db.createObjectStore(s, { keyPath: 'id' }); });
      };
      req.onsuccess = function () {
        var db = req.result;
        db.onversionchange = function () { db.close(); dbPromise = null; };
        resolve(db);
      };
      req.onerror = function () { dbPromise = null; reject(req.error || new Error('Could not open the layer database.')); };
      req.onblocked = function () { dbPromise = null; reject(new Error('The layer database is blocked by another tab. Close other Toolkit tabs and try again.')); };
    });
    return dbPromise;
  }

  function request(r) {
    return new Promise(function (resolve, reject) { r.onsuccess = function () { resolve(r.result); }; r.onerror = function () { reject(r.error); }; });
  }
  function done(tx) {
    return new Promise(function (resolve, reject) {
      tx.oncomplete = function () { resolve(true); };
      tx.onerror = function () { reject(tx.error || new Error('Layer database error.')); };
      tx.onabort = function () { reject(tx.error || new Error('The layer could not be saved. The browser may be out of storage space.')); };
    });
  }

  /** Store one layer locally, removing its obsolete page-overlay copy. */
  function save(layer) {
    return open().then(function (db) {
      var meta = {}, data = { id: layer.id };
      Object.keys(layer).forEach(function (k) { if (BIG.indexOf(k) >= 0) data[k] = layer[k]; else meta[k] = layer[k]; });
      var tx = db.transaction(STORES, 'readwrite');
      tx.objectStore('meta').put(meta);
      tx.objectStore('data').put(data);
      tx.objectStore('slim').delete(layer.id); // Remove legacy page-overlay copies on save.
      return done(tx);
    }).then(function () { return layer.id; });
  }

  /** Every layer with its data, oldest first. */
  function loadAll() {
    return open().then(function (db) {
      var tx = db.transaction(['meta', 'data'], 'readonly');
      var metas = request(tx.objectStore('meta').getAll()), datas = request(tx.objectStore('data').getAll());
      return Promise.all([metas, datas]);
    }).then(function (res) {
      var byId = Object.create(null);
      res[1].forEach(function (d) { byId[d.id] = d; });
      return res[0].filter(function (m) { return byId[m.id]; }).map(function (m) {
        var d = byId[m.id];
        return Object.assign({}, m, { lons: d.lons, lats: d.lats, rows: d.rows, features:d.features, pointCoordinates:d.pointCoordinates });
      }).sort(function (a, b) { return (a.createdAt || 0) - (b.createdAt || 0); });
    });
  }

  /** Change small properties (colour, size, visibility, name, label field) without rewriting the data. */
  function updateMeta(id, patch) {
    return open().then(function (db) {
      var tx = db.transaction(['meta'], 'readwrite'), metas = tx.objectStore('meta');
      var fin = done(tx);
      return request(metas.get(id)).then(function (m) {
        if (!m) return null;
        var next = Object.assign({}, m, patch);
        metas.put(next);
        return fin.then(function () { return next; });
      });
    });
  }

  function remove(id) {
    return open().then(function (db) {
      var tx = db.transaction(STORES, 'readwrite');
      STORES.forEach(function (s) { tx.objectStore(s).delete(id); });
      return done(tx);
    });
  }

  function clear() {
    return open().then(function (db) {
      var tx = db.transaction(STORES, 'readwrite');
      STORES.forEach(function (s) { tx.objectStore(s).clear(); });
      return done(tx);
    });
  }

  return { save: save, loadAll: loadAll, updateMeta: updateMeta, remove: remove, clear: clear };
});
