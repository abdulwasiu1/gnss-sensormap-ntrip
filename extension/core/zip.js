/* GNSS CORS SensorMap Tool Kit - minimal ZIP reader/writer (store + deflate) with no dependencies */
(function (root, factory) {
  'use strict';
  var api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  (root.__ksa = root.__ksa || {}).zip = api;
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  var CRC_TABLE = (function () {
    var t = new Uint32Array(256);
    for (var n = 0; n < 256; n++) {
      var c = n;
      for (var k = 0; k < 8; k++) c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1);
      t[n] = c >>> 0;
    }
    return t;
  })();

  function crc32(bytes) {
    var c = 0xFFFFFFFF;
    for (var i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xFF] ^ (c >>> 8);
    return (c ^ 0xFFFFFFFF) >>> 0;
  }

  function toBytes(data) {
    if (data instanceof Uint8Array) return data;
    if (typeof data === 'string') return new TextEncoder().encode(data);
    if (data instanceof ArrayBuffer) return new Uint8Array(data);
    if (ArrayBuffer.isView(data)) return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
    throw new Error('Unsupported zip entry data');
  }

  function dosDateTime(d) {
    d = d || new Date();
    var time = ((d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1)) & 0xFFFF;
    var date = (((d.getFullYear() - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate()) & 0xFFFF;
    return { time: time, date: date };
  }

  async function streamTransform(bytes, Ctor, format, limit) {
    var stream = new Blob([bytes]).stream().pipeThrough(new Ctor(format));
    var reader=stream.getReader(), chunks=[], total=0;
    try {
      while(true){var part=await reader.read();if(part.done)break;total+=part.value.length;
        if(limit!==undefined&&total>limit){await reader.cancel();throw new Error('ZIP decompression exceeded its declared size or safety limit.');}
        chunks.push(part.value);
      }
    } finally {reader.releaseLock();}
    var out=new Uint8Array(total), offset=0;chunks.forEach(function(c){out.set(c,offset);offset+=c.length;});return out;
  }
  async function inflateRaw(bytes, limit) {
    if (typeof DecompressionStream === 'undefined') throw new Error('This browser cannot decompress ZIP data (DecompressionStream missing).');
    return streamTransform(bytes, DecompressionStream, 'deflate-raw', Math.min(limit===undefined?1024*1024*1024:limit,1024*1024*1024));
  }
  async function deflateRaw(bytes) {
    return streamTransform(bytes, CompressionStream, 'deflate-raw');
  }

  /**
   * Build a ZIP archive.
   * entries: [{name, data: Uint8Array|string, date?}]. opts.compress (default true) uses deflate when available.
   */
  async function makeZip(entries, opts) {
    opts = opts || {};
    var compress = opts.compress !== false && typeof CompressionStream !== 'undefined';
    var enc = new TextEncoder();
    var parts = [], central = [], offset = 0;
    for (var i = 0; i < entries.length; i++) {
      var e = entries[i];
      var raw = toBytes(e.data);
      var nameBytes = enc.encode(e.name);
      var crc = crc32(raw);
      var method = 0, body = raw;
      if (compress && raw.length > 64) {
        var def = await deflateRaw(raw);
        if (def.length < raw.length) { method = 8; body = def; }
      }
      var dt = dosDateTime(e.date);
      var lh = new DataView(new ArrayBuffer(30));
      lh.setUint32(0, 0x04034b50, true); lh.setUint16(4, 20, true); lh.setUint16(6, 0x0800, true);
      lh.setUint16(8, method, true); lh.setUint16(10, dt.time, true); lh.setUint16(12, dt.date, true);
      lh.setUint32(14, crc, true); lh.setUint32(18, body.length, true); lh.setUint32(22, raw.length, true);
      lh.setUint16(26, nameBytes.length, true); lh.setUint16(28, 0, true);
      parts.push(new Uint8Array(lh.buffer), nameBytes, body);
      var ch = new DataView(new ArrayBuffer(46));
      ch.setUint32(0, 0x02014b50, true); ch.setUint16(4, 0x031E, true); ch.setUint16(6, 20, true); ch.setUint16(8, 0x0800, true);
      ch.setUint16(10, method, true); ch.setUint16(12, dt.time, true); ch.setUint16(14, dt.date, true);
      ch.setUint32(16, crc, true); ch.setUint32(20, body.length, true); ch.setUint32(24, raw.length, true);
      ch.setUint16(28, nameBytes.length, true); ch.setUint16(30, 0, true); ch.setUint16(32, 0, true);
      ch.setUint16(34, 0, true); ch.setUint16(36, 0, true); ch.setUint32(38, 0x81A40000, true); ch.setUint32(42, offset, true);
      central.push(new Uint8Array(ch.buffer), nameBytes);
      offset += 30 + nameBytes.length + body.length;
    }
    var cdSize = 0;
    central.forEach(function (c) { cdSize += c.length; });
    var end = new DataView(new ArrayBuffer(22));
    end.setUint32(0, 0x06054b50, true); end.setUint16(4, 0, true); end.setUint16(6, 0, true);
    end.setUint16(8, entries.length, true); end.setUint16(10, entries.length, true);
    end.setUint32(12, cdSize, true); end.setUint32(16, offset, true); end.setUint16(20, 0, true);
    var all = parts.concat(central, [new Uint8Array(end.buffer)]);
    var total = 0;
    all.forEach(function (p) { total += p.length; });
    var out = new Uint8Array(total), pos = 0;
    all.forEach(function (p) { out.set(p, pos); pos += p.length; });
    return out;
  }

  /** Read the central directory. Returns {entries:[{name, method, compSize, size, offset, crc}], bytes}. */
  function readZip(input) {
    var bytes = toBytes(input);
    var dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    var eocd = -1;
    for (var i = bytes.length - 22; i >= Math.max(0, bytes.length - 65557); i--) {
      if (dv.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
    }
    if (eocd < 0) throw new Error('Not a valid ZIP/XLSX file (end of central directory not found).');
    var count = dv.getUint16(eocd + 10, true);
    if(count>10000||dv.getUint16(eocd+4,true)||dv.getUint16(eocd+6,true))throw new Error('ZIP has too many entries or uses unsupported multi-disk storage.');
    var cdOffset = dv.getUint32(eocd + 16, true);
    var cdSize=dv.getUint32(eocd+12,true), expanded=0, seen=new Set();
    if(cdOffset+cdSize>eocd)throw new Error('Corrupt ZIP directory bounds.');
    var entries = [], p = cdOffset, dec = new TextDecoder('utf-8');
    for (var k = 0; k < count; k++) {
      if(p+46>eocd)throw new Error('Corrupt ZIP directory entry.');
      if (dv.getUint32(p, true) !== 0x02014b50) throw new Error('Corrupt ZIP central directory.');
      var flags = dv.getUint16(p + 8, true);
      var nameLen = dv.getUint16(p + 28, true), extraLen = dv.getUint16(p + 30, true), cmtLen = dv.getUint16(p + 32, true);
      if(p+46+nameLen+extraLen+cmtLen>eocd)throw new Error('Corrupt ZIP directory length.');
      var name=dec.decode(bytes.subarray(p+46,p+46+nameLen)), size=dv.getUint32(p+24,true);
      if(/^(?:[\\/]|[A-Za-z]:)/.test(name)||name.split(/[\\/]/).includes('..')||/[\x00-\x1f]/.test(name)||seen.has(name.toLowerCase()))throw new Error('Unsafe or duplicate ZIP entry name.');
      seen.add(name.toLowerCase());expanded+=size;
      if(size>1024*1024*1024||expanded>2048*1024*1024)throw new Error('Expanded ZIP exceeds the safety limit (1 GB per entry, 2 GB total).');
      entries.push({
        name: dec.decode(bytes.subarray(p + 46, p + 46 + nameLen)),
        method: dv.getUint16(p + 10, true), crc: dv.getUint32(p + 16, true),
        compSize: dv.getUint32(p + 20, true), size: dv.getUint32(p + 24, true),
        offset: dv.getUint32(p + 42, true), encrypted: (flags & 1) === 1
      });
      p += 46 + nameLen + extraLen + cmtLen;
    }
    return { entries: entries, bytes: bytes };
  }

  async function extract(zip, entry) {
    if (entry.encrypted) throw new Error('This file is password-protected.');
    var bytes = zip.bytes, dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    var p = entry.offset;
    if(p+30>bytes.length)throw new Error('Corrupt ZIP entry bounds.');
    if (dv.getUint32(p, true) !== 0x04034b50) throw new Error('Corrupt ZIP entry header.');
    var nameLen = dv.getUint16(p + 26, true), extraLen = dv.getUint16(p + 28, true);
    var start = p + 30 + nameLen + extraLen;
    if(start+entry.compSize>bytes.length)throw new Error('Truncated ZIP entry.');
    var raw = bytes.subarray(start, start + entry.compSize);
    var out;
    if (entry.method === 0) out=raw;
    else if (entry.method === 8) out=await inflateRaw(raw,entry.size);
    else throw new Error('Unsupported ZIP compression method ' + entry.method);
    if(out.length!==entry.size||crc32(out)!==entry.crc)throw new Error('ZIP entry size or checksum does not match.');
    return out;
  }

  return { crc32: crc32, makeZip: makeZip, readZip: readZip, extract: extract, inflateRaw: inflateRaw, toBytes: toBytes };
});
