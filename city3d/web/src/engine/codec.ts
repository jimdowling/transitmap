/** Inverse of tools/bake/codec.py: byte planes -> zigzag deltas -> values. */
export type Sections = Record<string, any>;
const unI2 = (src: Uint8Array, o: number, n: number, c: number) => {
  const out = new Int16Array(n * c);
  for (let j = 0; j < c; j++) { const lo = o + j * 2 * n, hi = lo + n; let v = 0; for (let i = 0, k = j; i < n; i++, k += c) { const z = src[lo + i] | (src[hi + i] << 8); v = (v + ((z >>> 1) ^ -(z & 1))) | 0; out[k] = v; } }
  return out;
};
const unU1 = (src: Uint8Array, o: number, n: number, c: number) => { const out = new Uint8Array(n * c); for (let j = 0; j < c; j++) { let v = 0, p = o + j * n; for (let i = 0, k = j; i < n; i++, k += c) { v = (v + src[p++]) & 255; out[k] = v; } } return out; };
const unU2 = (src: Uint8Array, o: number, n: number) => { const out = new Uint16Array(n); let v = 0; for (let i = 0; i < n; i++) { const z = src[o + i] | (src[o + n + i] << 8); v = (v + ((z >>> 1) ^ -(z & 1))) & 65535; out[i] = v; } return out; };
const unU4 = (src: Uint8Array, o: number, n: number) => { const out = new Uint32Array(n); let v = 0; for (let i = 0; i < n; i++) { const z = (src[o + i] | (src[o + n + i] << 8) | (src[o + 2 * n + i] << 16) | (src[o + 3 * n + i] << 24)) >>> 0; v = (v + ((z >>> 1) ^ -(z & 1))) | 0; out[i] = v; } return out; };
export function decodeTile(buf: ArrayBuffer): { head: any; s: Sections } {
  const dv = new DataView(buf); if (dv.getUint32(0) !== 0x4c425432) throw new Error('unknown tile format'); // "LBT2"
  const hl = dv.getUint32(4, true), head = JSON.parse(new TextDecoder().decode(new Uint8Array(buf, 8, hl))), src = new Uint8Array(buf), o = 8 + hl, s: Sections = {};
  for (const [k, [off, n, t, c]] of Object.entries<any>(head.s)) s[k] = t === 'i2' ? unI2(src, o + off, n / c, c) : t === 'u1' ? unU1(src, o + off, n / c, c) : t === 'u2' ? unU2(src, o + off, n) : unU4(src, o + off, n);
  delete head.s; return { head, s };
}
export function decodeHeight(buf: ArrayBuffer, w: number, h: number): Int16Array {
  const src = new Uint8Array(buf); if (new DataView(buf).getUint32(0) !== 0x4c424832) return new Int16Array(buf); // "LBH2"
  const d = unI2(src, 4, w * h, 1); for (let r = 0; r < h; r++) { let v = 0; for (let i = r * w, e = i + w; i < e; i++) { v = (v + d[i]) | 0; d[i] = v; } } return d;
}
