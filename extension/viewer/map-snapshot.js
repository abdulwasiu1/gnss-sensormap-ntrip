// The export uses the packaged Natural Earth atlas, then the visible Leaflet
// overlays. No live tile, page screenshot or third-party HTML renderer is needed.
function drawLand(context, map, countries) {
  context.fillStyle = '#ecebdc';
  context.strokeStyle = '#a5b7aa';
  context.lineWidth = 0.7;
  for (const {geometry} of countries.features) {
    const polygons = geometry.type === 'Polygon' ? [geometry.coordinates] : geometry.coordinates;
    for (const polygon of polygons) {
      context.beginPath();
      for (const ring of polygon) {
        for (const [index, [lng, lat]] of ring.entries()) {
          const point = map.latLngToContainerPoint([lat, lng]);
          if (index === 0) context.moveTo(point.x, point.y);
          else context.lineTo(point.x, point.y);
        }
        context.closePath();
      }
      context.fill('evenodd');
      context.stroke();
    }
  }
}

function paintSymbol(context, svg, left, top, width, height) {
  // The application creates only these three SVG primitives in marker icons.
  const box = svg.viewBox.baseVal;
  context.save();
  context.translate(left, top);
  context.scale(width / box.width, height / box.height);
  for (const shape of svg.querySelectorAll('path,circle,rect')) {
    const style = getComputedStyle(shape);
    const path = new Path2D(shape.getAttribute('d') || '');
    if (shape.localName === 'circle') {
      path.arc(shape.cx.baseVal.value, shape.cy.baseVal.value, shape.r.baseVal.value, 0, 2 * Math.PI);
    } else if (shape.localName === 'rect') {
      path.roundRect(shape.x.baseVal.value, shape.y.baseVal.value, shape.width.baseVal.value,
        shape.height.baseVal.value, shape.rx.baseVal.value);
    }
    if (style.fill !== 'none') {
      context.fillStyle = style.fill;
      context.fill(path);
    }
    if (style.stroke !== 'none') {
      context.strokeStyle = style.stroke;
      context.lineWidth = parseFloat(style.strokeWidth);
      context.lineJoin = style.strokeLinejoin;
      context.stroke(path);
    }
  }
  context.restore();
}

function paintLabel(context, label, left, top, width, height) {
  const style = getComputedStyle(label.querySelector('span') || label);
  context.fillStyle = getComputedStyle(label).backgroundColor;
  context.fillRect(left, top, width, height);
  context.font = style.fontWeight + ' ' + style.fontSize + ' ' + style.fontFamily;
  context.fillStyle = style.color;
  context.textAlign = 'center';
  context.textBaseline = 'middle';
  context.fillText(label.textContent, left + width / 2, top + height / 2, width);
}

export function renderMapSnapshot(map, countries, dpi) {
  const viewport = map.getContainer().getBoundingClientRect();
  if (!viewport.width || !viewport.height) throw new Error('Make the map visible before exporting.');
  const scale = Math.min(dpi / 75, 8192 / Math.max(viewport.width, viewport.height),
    Math.sqrt(20000000 / (viewport.width * viewport.height)));
  const output = document.createElement('canvas');
  output.width = Math.round(viewport.width * scale);
  output.height = Math.round(viewport.height * scale);
  const context = output.getContext('2d', {alpha:false});
  context.scale(scale, scale);
  context.fillStyle = '#dcebf0';
  context.fillRect(0, 0, viewport.width, viewport.height);
  drawLand(context, map, countries);

  function drawElement(element) {
    const box = element.getBoundingClientRect();
    if (!box.width || !box.height || box.right < viewport.left || box.left > viewport.right ||
        box.bottom < viewport.top || box.top > viewport.bottom) return;
    const style = getComputedStyle(element);
    if (style.visibility !== 'visible') return;
    const bounds = [box.left - viewport.left, box.top - viewport.top, box.width, box.height];
    context.save();
    context.globalAlpha = Number(style.opacity);
    if (element.localName === 'svg') {
      context.globalAlpha *= Number(getComputedStyle(element.parentElement).opacity);
      paintSymbol(context, element, ...bounds);
    } else if (element.classList.contains('leaflet-tooltip')) {
      paintLabel(context, element, ...bounds);
    } else {
      if (element instanceof HTMLImageElement && !element.naturalWidth) {
        throw new Error('A point icon is still loading. Try exporting again.');
      }
      context.drawImage(element, ...bounds);
    }
    context.restore();
  }

  const overlay = map.getPane('overlayPane');
  for (const canvas of overlay.querySelectorAll('canvas')) {
    if (!canvas.closest('.leaflet-gl-layer, .maplibregl-map')) drawElement(canvas);
  }
  const icons = Array.from(map.getPane('markerPane').querySelectorAll('.leaflet-marker-icon'));
  icons.sort((a,b) => Number(a.style.zIndex) - Number(b.style.zIndex));
  for (const icon of icons) {
    const symbol = icon.querySelector('svg') || (icon instanceof HTMLImageElement ? icon : null);
    if (symbol) drawElement(symbol);
  }
  for (const label of map.getPane('tooltipPane').querySelectorAll('.leaflet-tooltip')) drawElement(label);
  return output;
}
