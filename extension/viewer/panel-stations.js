/* Stations tab: search, sort, and the list with the reason for each rating. */
import { h, append, clear, glyph, CAT_LABEL, fmtCoord, fmtDur, copyText, toast, plural, debounce } from './dom.js';
import { S, actions, visibleStations, reasonLine } from './state.js';

let listEl, summaryEl, noteEl, inputEl, sortEl, limit = 250, lastSig = '';

export function initStations(root) {
  inputEl = h('input', {
    type: 'search', class: 'input', placeholder: 'Search stations', 'aria-label': 'Search stations', autocomplete: 'off', spellcheck: 'false',
    oninput: debounce(() => { S.query = inputEl.value; limit = 250; actions.refreshView(); }, 140)
  });
  sortEl = h('select', { class: 'input', 'aria-label': 'Sort stations', onchange: () => { S.sort = sortEl.value; actions.refreshView(); actions.savePrefs(); } },
    h('option', { value: 'health', text: 'Worst first' }), h('option', { value: 'name', text: 'Name' }),
    h('option', { value: 'latency', text: 'Latency, highest first' }), h('option', { value: 'age', text: 'Last update, oldest first' }));
  sortEl.value = S.sort;
  summaryEl = h('div', { class: 'list-summary', 'aria-live': 'polite' });
  noteEl = h('div', { class: 'list-note' });
  listEl = h('div', { class: 'slist', role: 'listbox', 'aria-label': 'Stations' });
  listEl.addEventListener('keydown', onKey);
  clear(root).append(h('div', { class: 'tools' }, inputEl, sortEl), summaryEl, noteEl, listEl);
}

function onKey(e) {
  if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp' && e.key !== 'Home' && e.key !== 'End') return;
  const rows = Array.from(listEl.querySelectorAll('.srow'));
  if (!rows.length) return;
  const cur = rows.indexOf(document.activeElement.closest ? document.activeElement.closest('.srow') : null);
  let next = e.key === 'Home' ? 0 : e.key === 'End' ? rows.length - 1 : Math.min(rows.length - 1, Math.max(0, (cur < 0 ? 0 : cur) + (e.key === 'ArrowDown' ? 1 : -1)));
  e.preventDefault();
  rows[next].focus();
}

function valueText(st) {
  const r = st.res;
  if (S.sort === 'age' && r.ageSec != null) return fmtDur(r.ageSec);
  if (r.latencySec != null) return fmtDur(r.latencySec);
  if (r.ageSec != null) return fmtDur(r.ageSec);
  return '';
}

function detail(st) {
  const r = st.row;
  const kv = Object.keys(r.rec).filter((k) => k.indexOf('__') !== 0).map((k) => [k, r.rec[k]]).filter((p) => p[1] !== null && p[1] !== undefined && p[1] !== '' && typeof p[1] !== 'object');
  const coords = r.hasCoords ? fmtCoord(r.lon, 6) + ', ' + fmtCoord(r.lat, 6) : '';
  return h('div', { class: 'sdetail', onclick: (e) => e.stopPropagation(), onkeydown: (e) => e.stopPropagation() },
    h('div', { class: 'sd-cat' }, glyph(st.cat, 16), h('strong', { text: CAT_LABEL[st.cat] })),
    h('ul', { class: 'reasons' }, st.res.reasons.map((t) => h('li', { text: t }))),
    r.hasCoords
      ? h('div', { class: 'coordline' }, h('span', { text: 'Longitude, latitude: ' + coords }),
        h('button', { type: 'button', class: 'btn small', onclick: async () => { toast((await copyText(coords)) ? 'Coordinates copied' : 'Copy failed. Select the text and copy it.'); } }, 'Copy'))
      : h('p', { class: 'muted', text: 'This station has no usable coordinates, so it is not on the map.' }),
    h('table', { class: 'kv' }, h('tbody', null, kv.map((p) => h('tr', null, h('th', { text: p[0] }), h('td', { text: String(p[1]).length > 200 ? String(p[1]).slice(0, 200) + '…' : String(p[1]) }))))));
}

function rowEl(st, selected, first) {
  const el = h('div', {
    class: 'srow c-' + st.cat + (selected ? ' sel' : ''), role: 'option', 'aria-selected': selected ? 'true' : 'false', tabindex: selected || first ? '0' : '-1', dataset: { key: st.key },
    onclick: () => actions.selectStation(st.key, { pan: true, toggle: true }),
    onkeydown: (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); actions.selectStation(st.key, { pan: true, toggle: true }); } }
  },
    glyph(st.cat, 20),
    h('div', { class: 'sname' }, h('span', { text: st.name }), st.row.hasCoords ? null : h('span', { class: 'tag', text: 'no coordinates' })),
    h('div', { class: 'sval', text: valueText(st) }),
    h('div', { class: 'swhy', text: reasonLine(st) }));
  if (selected) el.appendChild(detail(st));
  return el;
}

export function updateStations() {
  if (!listEl) return;
  if (document.activeElement !== inputEl) inputEl.value = S.query;
  const all = S.stations, shown = visibleStations();
  clear(summaryEl); clear(noteEl);
  if (!all.length) {
    summaryEl.textContent = '';
    clear(listEl).append(h('p', { class: 'empty-note', text: 'No stations yet. Open the Sensor Map page and let it load, then choose Scan page again.' }));
    return;
  }
  const filterText = S.filterCat ? CAT_LABEL[S.filterCat].toLowerCase() + ' only' : '';
  append(summaryEl, [h('span', { text: 'Showing ' + shown.length + ' of ' + plural(all.length, 'station') + (filterText ? ', ' + filterText : '') }),
    S.filterCat || S.query ? h('button', { type: 'button', class: 'link', onclick: () => { S.query = ''; inputEl.value = ''; actions.setFilter(null); } }, 'Show all') : null]);
  const noCoords = S.table ? S.table.noCoords : 0;
  if (noCoords) noteEl.append(h('p', { class: 'note', text: plural(noCoords, 'station') + (noCoords === 1 ? ' has' : ' have') + ' no usable coordinates and ' + (noCoords === 1 ? 'is' : 'are') + ' not on the map or in the shapefile.' }));

  const frag = document.createDocumentFragment();
  const part = shown.slice(0, limit);
  const hasSel = part.some((s) => s.key === S.selectedKey);
  part.forEach((st, i) => frag.appendChild(rowEl(st, st.key === S.selectedKey, !hasSel && i === 0)));
  if (!shown.length) frag.appendChild(h('p', { class: 'empty-note', text: 'No stations match.' }));
  if (shown.length > limit) frag.appendChild(h('button', { type: 'button', class: 'btn more', onclick: () => { limit += 250; updateStations(); } }, 'Show ' + Math.min(250, shown.length - limit) + ' more'));
  clear(listEl).appendChild(frag);
}

export function revealSelected() {
  const el = listEl && listEl.querySelector('.srow.sel');
  if (el) el.scrollIntoView({ block: 'nearest' });
}

export function resetLimit() { limit = 250; }
