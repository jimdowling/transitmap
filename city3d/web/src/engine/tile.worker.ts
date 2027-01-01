/** Fetches and decodes tiles off the main thread. */
import { decodeTile } from './codec.ts';
const post = postMessage as unknown as (m: unknown, t?: Transferable[]) => void;
onmessage = async (e: MessageEvent<{ id: number; url: string }>) => {
  const { id, url } = e.data;
  try { const r = await fetch(url); if (!r.ok) throw new Error(String(r.status)); const { head, s } = decodeTile(await r.arrayBuffer()); let bytes = 0; const t = Object.values(s).map((a: any) => { bytes += a.byteLength; return a.buffer as ArrayBuffer; }); post({ id, head, s, bytes }, t); }
  catch (err) { post({ id, error: String(err) }); }
};
