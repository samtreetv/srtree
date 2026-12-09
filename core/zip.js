// SRTREE · zip.js — a tiny "store" zip writer (no compression: PNGs are already compressed).
const T = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
const crc32 = u8 => { let c = 0xFFFFFFFF; for (let i = 0; i < u8.length; i++) c = T[(c ^ u8[i]) & 255] ^ (c >>> 8); return (c ^ 0xFFFFFFFF) >>> 0; };

export class Zip {
  constructor() { this.parts = []; this.dir = []; this.off = 0; }
  async add(name, data) {
    const u8 = data instanceof Blob ? new Uint8Array(await data.arrayBuffer()) : typeof data === 'string' ? new TextEncoder().encode(data) : new Uint8Array(data);
    const nm = new TextEncoder().encode(name), crc = crc32(u8), d = new Date();
    const dt = ((d.getFullYear() - 1980) << 9 | (d.getMonth() + 1) << 5 | d.getDate()) & 0xffff, tm = (d.getHours() << 11 | d.getMinutes() << 5 | (d.getSeconds() >> 1)) & 0xffff;
    const h = new DataView(new ArrayBuffer(30));
    h.setUint32(0, 0x04034b50, true); h.setUint16(4, 20, true); h.setUint16(6, 0x0800, true); h.setUint16(8, 0, true);
    h.setUint16(10, tm, true); h.setUint16(12, dt, true); h.setUint32(14, crc, true); h.setUint32(18, u8.length, true); h.setUint32(22, u8.length, true);
    h.setUint16(26, nm.length, true); h.setUint16(28, 0, true);
    this.parts.push(h.buffer, nm, u8);
    this.dir.push({ nm, crc, size: u8.length, off: this.off, dt, tm });
    this.off += 30 + nm.length + u8.length;
  }
  blob() {
    const cd = []; let cdSize = 0;
    for (const f of this.dir) {
      const c = new DataView(new ArrayBuffer(46));
      c.setUint32(0, 0x02014b50, true); c.setUint16(4, 20, true); c.setUint16(6, 20, true); c.setUint16(8, 0x0800, true); c.setUint16(10, 0, true);
      c.setUint16(12, f.tm, true); c.setUint16(14, f.dt, true); c.setUint32(16, f.crc, true); c.setUint32(20, f.size, true); c.setUint32(24, f.size, true);
      c.setUint16(28, f.nm.length, true); c.setUint32(42, f.off, true);
      cd.push(c.buffer, f.nm); cdSize += 46 + f.nm.length;
    }
    const e = new DataView(new ArrayBuffer(22));
    e.setUint32(0, 0x06054b50, true); e.setUint16(8, this.dir.length, true); e.setUint16(10, this.dir.length, true);
    e.setUint32(12, cdSize, true); e.setUint32(16, this.off, true);
    return new Blob([...this.parts, ...cd, e.buffer], { type: 'application/zip' });
  }
}
