/* Layers tab: user layers from CSV / Excel files. */
import { h, clear, fmtNum, plural } from './dom.js';
import { S, actions, layersLib } from './state.js';

let root;

export function initLayers(el) { root = el; updateLayers(); }

function swatches(layer) {
  const box = h('div', { class: 'swatches', role: 'radiogroup', 'aria-label': 'Colour of ' + layer.name });
  layersLib.LAYER_COLORS.forEach((c) => {
    box.appendChild(h('button', {
      type: 'button', class: 'sw' + (layer.color.toLowerCase() === c ? ' on' : ''), role: 'radio', 'aria-checked': layer.color.toLowerCase() === c ? 'true' : 'false', 'aria-label': c,
      style: { background: c }, onclick: () => actions.updateLayer(layer.id, { color: c })
    }));
  });
  const custom = h('input', { type: 'color', class: 'sw-custom', value: /^#[0-9a-f]{6}$/i.test(layer.color) ? layer.color : '#1983fb', 'aria-label': 'Other colour', title: 'Other colour', onchange: () => actions.updateLayer(layer.id, { color: custom.value }) });
  box.appendChild(custom);
  return box;
}

function card(layer) {
  const nameInput = h('input', { type: 'text', class: 'input name', value: layer.name, 'aria-label': 'Layer name', onchange: () => actions.updateLayer(layer.id, { name: nameInput.value.trim() || layer.name }) });
  const label = h('select', { class: 'input', 'aria-label': 'Label points with', onchange: () => actions.updateLayer(layer.id, { labelField: +label.value }) },
    h('option', { value: '-1', text: 'No labels' }), layer.headers.map((hd, i) => h('option', { value: String(i), text: String(hd) })));
  label.value = String(layer.labelField);
  const size = h('input', {
    type: 'range', min: '3', max: '16', step: '1', value: String(layer.size || 6), 'aria-label': 'Point size',
    oninput: () => actions.updateLayer(layer.id, { size: +size.value }, { persist: false }),
    onchange: () => actions.updateLayer(layer.id, { size: +size.value })
  });
  const shape = h('select', { class: 'input', 'aria-label': 'Point shape', onchange: () => actions.updateLayer(layer.id, { shape: shape.value }) },
    ['circle','square','diamond','star'].map(value=>h('option',{value,text:value[0].toUpperCase()+value.slice(1)})));
  shape.value = layer.shape || 'circle';
  const range=(title,key,min,max,step,value)=>{const input=h('input',{type:'range',min,max,step,value:layer[key]??value,'aria-label':title,onchange:()=>actions.updateLayer(layer.id,{[key]:+input.value})});return h('label',{class:'field'},title,input);};
  const where = [layer.fileName ? 'from ' + layer.fileName : '', layer.sheet && layer.sheet !== layer.fileName ? 'sheet ' + layer.sheet : ''].filter(Boolean).join(', ');
  return h('article', { class: 'lcard' + (layer.visible ? '' : ' off'), dataset: { id: layer.id } },
    h('div', { class: 'lhead' },
      h('label', { class: 'switch', title: layer.visible ? 'Hide this layer' : 'Show this layer' }, h('input', { type: 'checkbox', checked: layer.visible, 'aria-label': 'Show ' + layer.name, onchange: (e) => actions.updateLayer(layer.id, { visible: e.target.checked }) }), h('span', { class: 'track' })),
      nameInput),
    h('p', { class: 'lmeta' }, plural(layer.count, layer.features?'feature':'point') + (where ? ' ' + where : '') + '.' + (layer.skipped ? ' ' + plural(layer.skipped, 'row') + ' had no usable coordinates.' : '') + (layer.truncated ? ' Only the first ' + fmtNum(layersLib.MAX_POINTS) + ' rows were read.' : '')),
    h('div', { class: 'lstyle' }, swatches(layer),
      h('label', { class: 'field inline' }, h('span', { text: 'Size' }), size), h('label', { class: 'field inline' }, h('span', { text: 'Shape' }), shape), h('label', { class: 'field inline grow' }, h('span', { text: 'Label' }), label)),
    h('div',{class:'lstyle'},range('Opacity','opacity',0.05,1,0.05,0.85),range('Label font size','labelFontSize',8,24,1,12),layer.features?range('Line thickness','lineWidth',1,12,1,2):null,layer.features?range('Fill opacity','fillOpacity',0,1,0.05,0.2):null),
    h('div', { class: 'lactions' },
      h('button',{class:'btn small',text:'Attribute Table',onclick:()=>actions.openTable(layer.id)}),
      h('button', { type: 'button', class: 'btn small', onclick: () => actions.fitLayer(layer.id) }, 'Zoom to'),
      h('button', { type: 'button', class: 'btn small', onclick: () => actions.exportLayer(layer.id, 'csv') }, 'Save as CSV'),
      h('button', { type: 'button', class: 'btn small', onclick: () => actions.exportLayer(layer.id, 'shp') }, 'Save as shapefile'),
      h('button', { type: 'button', class: 'btn small danger', onclick: () => { if (confirm('Remove the layer “' + layer.name + '” from the Toolkit?')) actions.removeLayer(layer.id); } }, 'Remove')));
}

export function updateLayers() {
  if (!root) return;
  const keepFocus = document.activeElement && root.contains(document.activeElement) ? { id: document.activeElement.closest('.lcard') && document.activeElement.closest('.lcard').dataset.id, tag: document.activeElement.getAttribute('aria-label') } : null;
  clear(root);
  root.append(h('button',{class:'btn danger clear-workspace',text:'Clear added data',onclick:()=>actions.clearWorkspace()}));
  root.append(h('label',{class:'field'},h('input',{type:'checkbox',checked:S.stationsVisible!==false,onchange:e=>actions.setStationVisibility(e.target.checked)}),'Show CORS stations'));
  root.append(
    h('div', { class: 'add-box' },
      h('button', { type: 'button', class: 'btn primary', onclick: () => actions.pickFiles() }, 'Add data file'),
      h('p', { class: 'help', text: 'Add CSV, Excel, GeoJSON, KML/KMZ or a shapefile ZIP. Map coordinate columns or choose the source CRS when prompted. You can also drop files onto the map.' })));
  if (!S.layers.length) {
    root.append(h('p', { class: 'empty-note', text: 'No imported layers yet. Add up to 10 layers. Files remain in this browser.' }));
    return;
  }
  const list = h('div', { class: 'lcards' });
  S.layers.forEach((l) => list.appendChild(card(l)));
  root.append(list);
  if (keepFocus && keepFocus.id) {
    const c = list.querySelector('[data-id="' + keepFocus.id + '"]');
    const el = c && keepFocus.tag ? Array.from(c.querySelectorAll('[aria-label]')).find((x) => x.getAttribute('aria-label') === keepFocus.tag) : null;
    if (el) el.focus();
  }
}
