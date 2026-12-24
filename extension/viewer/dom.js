/* Small DOM helpers for the viewer. Text from the page or from files is only ever put in with textContent, never as HTML. */

const SVG_NS = 'http://www.w3.org/2000/svg';

/** h('div', {class:'a', onclick: fn, 'aria-label': 'x'}, child, 'text', [children]) */
export function h(tag, attrs, ...kids) {
  const el = document.createElement(tag);
  if (attrs) {
    for (const k of Object.keys(attrs)) {
      const v = attrs[k];
      if (v === undefined || v === null || v === false) continue;
      if (k === 'class') el.className = v;
      else if (k === 'text') el.textContent = v;
      else if (k === 'dataset') Object.assign(el.dataset, v);
      else if (k === 'style' && typeof v === 'object') Object.assign(el.style, v);
      else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2).toLowerCase(), v);
      else if (v === true) el.setAttribute(k, '');
      else el.setAttribute(k, String(v));
    }
  }
  append(el, kids);
  return el;
}

export function append(el, kids) {
  for (const k of kids) {
    if (k === null || k === undefined || k === false) continue;
    if (Array.isArray(k)) append(el, k);
    else if (k instanceof Node) el.appendChild(k);
    else el.appendChild(document.createTextNode(String(k)));
  }
  return el;
}

export function clear(el) { while (el.firstChild) el.removeChild(el.firstChild); return el; }
export const $ = (sel, root) => (root || document).querySelector(sel);
export const $$ = (sel, root) => Array.from((root || document).querySelectorAll(sel));

export function svg(tag, attrs, ...kids) {
  const el = document.createElementNS(SVG_NS, tag);
  if (attrs) for (const k of Object.keys(attrs)) el.setAttribute(k, String(attrs[k]));
  for (const k of kids) if (k) el.appendChild(k);
  return el;
}

/* ------------------------------------------------------------------ health glyphs: shape + colour, never colour alone */

export const CATS = ['inactive', 'latency', 'active', 'unknown'];           // worst first
export const CAT_LABEL = { active: 'Active', latency: 'Warning', inactive: 'Inactive', unknown: 'Unknown' };
export const CAT_VAR = { active: 'var(--active)', latency: 'var(--latency)', inactive: 'var(--inactive)', unknown: 'var(--unknown)' };

/** Marker path/markup shared by the list glyphs and the map markers (24 x 24 box). */
export function glyphShape(cat) {
  switch (cat) {
    case 'active': return '<circle cx="12" cy="12" r="6.6"/>';
    case 'latency': return '<path d="M12 4.6 20 18.6H4z"/>';
    case 'inactive': return '<rect x="6" y="6" width="12" height="12" rx="1.6"/>';
    default: return '<circle cx="12" cy="12" r="5.6"/>';
  }
}

export function glyph(cat, size = 18) {
  const wrap = document.createElement('span');
  wrap.className = 'glyph glyph-' + cat;
  wrap.style.width = wrap.style.height = size + 'px';
  // Static markup built from constants only (no page data).
  wrap.innerHTML = '<svg viewBox="0 0 24 24" width="' + size + '" height="' + size + '" aria-hidden="true" focusable="false">' + glyphShape(cat) + '</svg>';
  return wrap;
}

/* ------------------------------------------------------------------ formatting */

export function fmtNum(n, d = 0) {
  if (n === null || n === undefined || !isFinite(n)) return '';
  return Number(n).toLocaleString('en-US', { maximumFractionDigits: d, minimumFractionDigits: 0 });
}

export function fmtDur(sec) {
  if (sec === null || sec === undefined || !isFinite(sec)) return '';
  if (sec < 1) return Math.round(sec * 1000) + ' ms';
  if (sec < 60) return (sec < 10 ? Math.round(sec * 10) / 10 : Math.round(sec)) + ' s';
  if (sec < 3600) return Math.round(sec / 60) + ' min';
  if (sec < 172800) return Math.round(sec / 360) / 10 + ' h';
  return Math.round(sec / 8640) / 10 + ' days';
}

export function fmtClock(ms) {
  if (!ms) return '';
  const d = new Date(ms + 3 * 3600e3), p = (n) => (n < 10 ? '0' : '') + n;
  return d.getUTCFullYear() + '-' + p(d.getUTCMonth() + 1) + '-' + p(d.getUTCDate()) + ' ' + p(d.getUTCHours()) + ':' + p(d.getUTCMinutes()) + ':' + p(d.getUTCSeconds());
}

export function ago(ms) {
  if (!ms) return '';
  const s = Math.max(0, (Date.now() - ms) / 1000);
  if (s < 45) return 'just now';
  if (s < 3600) return Math.round(s / 60) + ' min ago';
  if (s < 86400) return Math.round(s / 3600) + ' h ago';
  return Math.round(s / 86400) + ' days ago';
}

export function fmtCoord(v, d = 6) { return v === null || v === undefined ? '' : (Math.round(v * 10 ** d) / 10 ** d).toFixed(d).replace(/0+$/, '').replace(/\.$/, ''); }

export function plural(n, one, many) { return n + ' ' + (n === 1 ? one : many || one + 's'); }

const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });
export const natCompare = (a, b) => collator.compare(String(a), String(b));

/* ------------------------------------------------------------------ toasts and downloads */

let toastTimer = 0;
export function toast(message, kind) {
  const host = document.getElementById('toast');
  if (!host) return;
  host.textContent = message;
  host.className = 'toast show' + (kind ? ' ' + kind : '');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { host.className = 'toast'; }, kind === 'error' ? 8000 : 3800);
}

export function download(bytes, filename, mime) {
  const blob = new Blob([bytes], { type: mime || 'application/octet-stream' });
  const url = URL.createObjectURL(blob);
  const a = h('a', { href: url, download: filename });
  document.body.appendChild(a);
  a.click();
  setTimeout(() => { a.remove(); URL.revokeObjectURL(url); }, 4000);
}

export async function copyText(text) {
  try { await navigator.clipboard.writeText(text); return true; }
  catch (e) {
    const ta = h('textarea', { style: { position: 'fixed', opacity: '0' } });
    ta.value = text; document.body.appendChild(ta); ta.select();
    let ok = false; try { ok = document.execCommand('copy'); } catch (e2) { ok = false; }
    ta.remove(); return ok;
  }
}

export function debounce(fn, ms) {
  let t = 0;
  return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); };
}

export function safeStorage() {
  return {
    get(k, d) { try { const v = localStorage.getItem(k); return v === null ? d : JSON.parse(v); } catch (e) { return d; } },
    set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) { /* storage may be blocked */ }
    }
  };
}
