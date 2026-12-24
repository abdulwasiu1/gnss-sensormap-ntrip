/* Shared, case-insensitive SensorMap recognition. No domain allowlist. */
(function(root) {
  'use strict';
  const api = {
    pages: [
      {name:'KSA-CORS', url:'https://ksacors.geoportal.sa/Map/SensorMap.aspx'},
      {name:'VRS Now US', url:'https://vrsnow.us/Map/SensorMap.aspx'}
    ],
    pagesFor(reg, cfg = {}) {
      const catalog = new Map(this.pages.map(p => [this.network(p.url), p.url]));
      for (const ds of Object.values(reg?.datasets || {})) {
        if (this.isSensorMap(ds.sourcePage)) catalog.set(this.network(ds.sourcePage), this.clean(ds.sourcePage));
      }
      if (this.isSensorMap(cfg.sourcePage)) catalog.set(this.network(cfg.sourcePage), this.clean(cfg.sourcePage));
      return catalog;
    },
    isSensorMap(value) { try { const u = new URL(value); return /^https?:$/.test(u.protocol) && /\/map\/sensormap(?:out)?\.aspx$/i.test(u.pathname); } catch { return false; } },
    network(value) { try { const u = new URL(value); return u.origin + u.pathname.replace(/\/map\/sensormap(?:out)?\.aspx.*$/i, '').toLowerCase(); } catch { return ''; } },
    clean(value) { try { const u = new URL(value); return u.origin + u.pathname; } catch { return ''; } }
  };
  (root.__ksa = root.__ksa || {}).site = api;
  if (typeof module === 'object' && module.exports) module.exports = api;
})(typeof self !== 'undefined' ? self : this);
