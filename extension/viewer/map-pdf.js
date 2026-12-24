// One opaque map canvas, one PDF page. Use lossless RGB so small station labels
// survive printing. Only pixel bytes enter the image stream, never user markup.
async function compressedRgb(canvas) {
  const context = canvas.getContext('2d');
  const compressor = new CompressionStream('deflate');
  const compressed = new Response(compressor.readable).arrayBuffer();
  const writer = compressor.writable.getWriter();
  try {
    for (let top = 0; top < canvas.height; top += 128) {
      const rows = Math.min(128, canvas.height - top);
      const pixels = context.getImageData(0, top, canvas.width, rows).data;
      const rgb = new Uint8Array(rows * canvas.width * 3);
      let out = 0;
      for (let i = 0; i < pixels.length; i += 4) {
        rgb[out++] = pixels[i];
        rgb[out++] = pixels[i + 1];
        rgb[out++] = pixels[i + 2];
      }
      await writer.write(rgb);
    }
    await writer.close();
    return new Uint8Array(await compressed);
  } catch (error) {
    await writer.abort(error).catch(() => {});
    await compressed.catch(() => {});
    throw error;
  }
}

export async function mapPdf(canvas, millimetres) {
  const [width, height] = millimetres.map(mm => (mm * 72 / 25.4).toFixed(4));
  const image = await compressedRgb(canvas);
  const encoder = new TextEncoder();
  const parts = [];
  const offsets = [0];
  let size = 0;
  function append(value) {
    const bytes = typeof value === 'string' ? encoder.encode(value) : value;
    parts.push(bytes);
    size += bytes.length;
  }
  function addObject(dictionary, stream) {
    const id = offsets.length;
    offsets.push(size);
    append(id + ' 0 obj\n<< ' + dictionary);
    if (stream) {
      append(' /Length ' + stream.length + ' >>\nstream\n');
      append(stream);
      append('\nendstream');
    } else {
      append(' >>');
    }
    append('\nendobj\n');
  }

  append('%PDF-1.4\n');
  append(new Uint8Array([37, 226, 227, 207, 211, 10]));
  addObject('/Type /Catalog /Pages 2 0 R');
  addObject('/Type /Pages /Count 1 /Kids [3 0 R]');
  addObject('/Type /Page /Parent 2 0 R /MediaBox [0 0 ' + width + ' ' + height +
    '] /Resources << /XObject << /Map 5 0 R >> >> /Contents 4 0 R');
  const commands = 'q\n' + width + ' 0 0 ' + height + ' 0 0 cm\n/Map Do\nQ';
  addObject('', encoder.encode(commands));
  addObject('/Type /XObject /Subtype /Image /Width ' + canvas.width +
    ' /Height ' + canvas.height + ' /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /FlateDecode', image);

  const start = size;
  append('xref\n0 ' + offsets.length + '\n0000000000 65535 f \n');
  for (const offset of offsets.slice(1)) {
    append(String(offset).padStart(10, '0') + ' 00000 n \n');
  }
  append('trailer\n<< /Size ' + offsets.length + ' /Root 1 0 R >>\nstartxref\n' + start + '\n%%EOF\n');
  return new Blob(parts, {type:'application/pdf'});
}
