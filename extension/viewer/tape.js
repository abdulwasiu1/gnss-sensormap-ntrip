/* The network tape: one tick per station, worst first, height and colour by health, with the counts as filter buttons above it.
 * Height carries the rating too, so it still reads for people who cannot tell the colours apart. */
import { h, clear, CATS, CAT_LABEL, glyph, fmtNum, debounce } from './dom.js';
import { S, tapeStations, reasonLine, actions } from './state.js';

const HEIGHT = { inactive: 1, latency: 0.68, active: 0.4, unknown: 0.24 };
let activeIdx = -1;
let tip = null;

export function renderTape(root) {
  const old = root.querySelector('.ticks');
  if (old && old._ro) old._ro.disconnect();
  clear(root);
  const sts = tapeStations();
  const counts = S.cls ? S.cls.counts : { active: 0, latency: 0, inactive: 0, unknown: 0 };

  const plates = h('div', { class: 'plates', role: 'group', 'aria-label': 'Show stations by health' });
  plates.append(h('button',{class:'plate',onclick:()=>actions.setFilter(null)},h('span',{class:'num',text:String(S.stations.length)}),h('span',{class:'lbl',text:'Total Stations'})));
  CATS.forEach((cat) => {
    const n = counts[cat] || 0;
    const pressed = S.filterCat === cat;
    plates.appendChild(h('button', {
      type: 'button', class: 'plate c-' + cat + (pressed ? ' on' : ''), 'aria-pressed': pressed ? 'true' : 'false', dataset: { cat },
      title: pressed ? 'Showing only ' + CAT_LABEL[cat].toLowerCase() + ' stations. Select again to show all.' : 'Show only ' + CAT_LABEL[cat].toLowerCase() + ' stations',
      onclick: () => actions.setFilter(pressed ? null : cat)
    }, glyph(cat, 20), h('span', { class: 'num', text: fmtNum(n) }), h('span', { class: 'lbl', text: CAT_LABEL[cat] })));
  });
  if (!sts.length) plates.appendChild(h('span', { class: 'plate-empty', text: 'No station data yet' }));
  else plates.appendChild(h('span', { class: 'tape-hint', text: 'Each bar is one station, worst first. Select a bar to find it.' }));

  const ticks = h('div', { class: 'ticks' + (sts.length ? '' : ' empty'), role: 'listbox', tabindex: sts.length ? '0' : '-1', 'aria-label': 'All stations by health, worst first. Use the arrow keys, then Enter to select.', 'aria-activedescendant': '' });
  const wrap = h('div', { class: 'tape-wrap' }, ticks);
  root.appendChild(plates);
  root.appendChild(wrap);
  tip = h('div', { class: 'tape-tip', role: 'tooltip', hidden: true });
  wrap.appendChild(tip);

  if (!sts.length) return;
  layoutTicks(ticks, sts);
  let lastWidth = ticks.clientWidth;
  const ro = new ResizeObserver(debounce(() => { if (Math.abs(ticks.clientWidth - lastWidth) > 4 && ticks.isConnected) { lastWidth = ticks.clientWidth; layoutTicks(ticks, tapeStations()); } }, 120));
  ro.observe(ticks);
  ticks._ro = ro;
}

function layoutTicks(ticks, sts) {
  clear(ticks);
  const W = Math.max(1, ticks.clientWidth || 600), GAP = Math.min(2,W/(sts.length*5)), GROUP_GAP = Math.min(12,W/30);
  let groups = 0, last = null;
  sts.forEach((s) => { if (s.cat !== last) { groups++; last = s.cat; } });
  const tw = Math.max(0.05, Math.min(14,(W - (groups - 1) * GROUP_GAP - (sts.length-groups+1)*GAP - 2) / sts.length));
  last = null;
  const H = 44;
  sts.forEach((s, i) => {
    const el = h('div', {
      class: 'tick c-' + s.cat + (s.key === S.selectedKey ? ' sel' : '') + (s.cat !== last && last !== null ? ' first' : ''), id: 'tick-' + i, role: 'option',
      'aria-selected': s.key === S.selectedKey ? 'true' : 'false', 'aria-label': s.name + ', ' + CAT_LABEL[s.cat],
      dataset: { key: s.key, i },
      style: { width: tw + 'px', height: Math.round(H * HEIGHT[s.cat]) + 'px', marginLeft: (s.cat !== last && last !== null ? GROUP_GAP : GAP) + 'px' }
    });
    last = s.cat;
    ticks.appendChild(el);
  });
  const sts2 = sts;
  ticks.onpointermove = (e) => {
    const t = e.target.closest && e.target.closest('.tick');
    if (!t) { hideTip(); return; }
    showTip(ticks, t, sts2[+t.dataset.i], e);
  };
  ticks.onpointerleave = hideTip;
  ticks.onclick = (e) => {
    const t = e.target.closest && e.target.closest('.tick');
    if (t) actions.selectStation(t.dataset.key, { pan: true });
  };
  ticks.onkeydown = (e) => {
    const n = sts2.length;
    if (!n) return;
    if (e.key === 'ArrowRight' || e.key === 'ArrowLeft' || e.key === 'Home' || e.key === 'End') {
      e.preventDefault();
      if (activeIdx < 0) activeIdx = Math.max(0, sts2.findIndex((s) => s.key === S.selectedKey));
      activeIdx = e.key === 'Home' ? 0 : e.key === 'End' ? n - 1 : Math.min(n - 1, Math.max(0, activeIdx + (e.key === 'ArrowRight' ? 1 : -1)));
      markActive(ticks, sts2);
    } else if ((e.key === 'Enter' || e.key === ' ') && activeIdx >= 0) {
      e.preventDefault();
      actions.selectStation(sts2[activeIdx].key, { pan: true });
    }
  };
  ticks.onblur = () => { activeIdx = -1; markActive(ticks, sts2); hideTip(); };
}

function markActive(ticks, sts) {
  ticks.querySelectorAll('.tick.kb').forEach((t) => t.classList.remove('kb'));
  if (activeIdx < 0) { ticks.setAttribute('aria-activedescendant', ''); hideTip(); return; }
  const el = ticks.querySelector('#tick-' + activeIdx);
  if (el) { el.classList.add('kb'); ticks.setAttribute('aria-activedescendant', el.id); showTip(ticks, el, sts[activeIdx], null); }
}

function showTip(ticks, tickEl, st, ev) {
  if (!tip || !st) return;
  tip.hidden = false;
  clear(tip);
  tip.appendChild(h('div', { class: 'tt-head' }, glyph(st.cat, 14), h('strong', { text: st.name })));
  tip.appendChild(h('div', { class: 'tt-cat', text: CAT_LABEL[st.cat] }));
  const why = reasonLine(st);
  if (why) tip.appendChild(h('div', { class: 'tt-why', text: why }));
  const wrapBox = ticks.parentElement.getBoundingClientRect(), r = tickEl.getBoundingClientRect();
  const w = tip.offsetWidth;
  let x = r.left + r.width / 2 - wrapBox.left - w / 2;
  x = Math.max(0, Math.min(wrapBox.width - w, x));
  tip.style.left = x + 'px';
}
function hideTip() { if (tip) tip.hidden = true; }

/** Update only the selection mark (cheap), keeping scroll and keyboard position. */
export function markSelected(root) {
  root.querySelectorAll('.tick').forEach((t) => {
    const sel = t.dataset.key === S.selectedKey;
    t.classList.toggle('sel', sel);
    t.setAttribute('aria-selected', sel ? 'true' : 'false');
  });
}
