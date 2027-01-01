/**
 * Named landmarks in the pinned DC pack.
 *
 * The published tiles draw those meshes with the window shader, and the mid and
 * far levels replace each one with a flat convex-hull extrusion. This module
 * keeps the real mesh, paints it as plain stone, and substitutes a dimensioned
 * obelisk where the baked shaft is the wrong shape. The White House stays the
 * OpenStreetMap residence (hipped roof, portico, colonnade, chimneys). It is
 * seated on the terrain and painted white, not replaced by a flat block.
 *
 * Coordinates are the bake frame: east, north, up, in metres.
 */

export const STONE = 4;
export const WHITE = 7;
const STYLE_STONE = 3;

/** NPS dimensions, metres. */
export const MONUMENT = { base: 16.802, top: 10.503, shaft: 152.4, apex: 169.164, tip: 1.7 };

export interface Built {
  east: number[];
  north: number[];
  up: number[];
  tint: number[];
  idx: number[];
}

class Acc {
  east: number[] = [];
  north: number[] = [];
  up: number[] = [];
  tint: number[] = [];
  idx: number[] = [];
  vert(e: number, n: number, u: number, tint: number) {
    this.east.push(e); this.north.push(n); this.up.push(u); this.tint.push(tint);
    return this.east.length - 1;
  }
  tri(a: number, b: number, c: number) { this.idx.push(a, b, c); }
  done(): Built { return { east: this.east, north: this.north, up: this.up, tint: this.tint, idx: this.idx }; }
}

function quadWalls(acc: Acc, ia: number, ib: number) {
  for (let i = 0; i < 4; i++) {
    const j = (i + 1) % 4;
    acc.tri(ia + i, ia + j, ib + j);
    acc.tri(ia + i, ib + j, ib + i);
  }
}

/** Square shaft, 55 ft base to 34.5 ft at 500 ft, then a marble pyramidion with an aluminium tip. */
export function obeliskMesh(cx: number, cy: number): Built {
  const acc = new Acc();
  const hb = MONUMENT.base / 2, ht = MONUMENT.top / 2;
  const ring = (half: number, z: number, tint: number) => {
    const i = acc.east.length;
    for (const [sx, sy] of [[-1, -1], [1, -1], [1, 1], [-1, 1]] as const) acc.vert(cx + sx * half, cy + sy * half, z, tint);
    return i;
  };
  const base = ring(hb, 0, STONE);
  const neck = ring(ht, MONUMENT.shaft, STONE);
  const tipZ = MONUMENT.apex - MONUMENT.tip;
  const tipHalf = ht * (MONUMENT.apex - tipZ) / (MONUMENT.apex - MONUMENT.shaft);
  const marble = ring(tipHalf, tipZ, STONE);
  const metal = ring(tipHalf, tipZ, WHITE);
  const apex = acc.vert(cx, cy, MONUMENT.apex, WHITE);
  quadWalls(acc, base, neck);
  quadWalls(acc, neck, marble);
  for (let i = 0; i < 4; i++) acc.tri(metal + i, metal + ((i + 1) % 4), apex);
  return acc.done();
}

const SLUG: Record<string, 'obelisk' | 'white-house' | 'stone'> = {
  'washington-monument': 'obelisk',
  'white-house': 'white-house',
  'us-capitol': 'stone',
  'lincoln-memorial': 'stone',
  'jefferson-memorial': 'stone',
  'smithsonian-castle': 'stone',
  'national-cathedral': 'stone',
  'loc-jefferson': 'stone',
};
const NAME: Record<string, 'obelisk' | 'white-house' | 'stone'> = {
  'Washington Monument': 'obelisk',
  'White House': 'white-house',
  'U.S. Capitol': 'stone',
  'Lincoln Memorial': 'stone',
  'Jefferson Memorial': 'stone',
  'Smithsonian Castle': 'stone',
  'Washington National Cathedral': 'stone',
  'Library of Congress (Thomas Jefferson Building)': 'stone',
};
const TITLE: Record<string, string> = {
  'washington-monument': 'Washington Monument',
  'white-house': 'White House',
  'us-capitol': 'U.S. Capitol',
  'lincoln-memorial': 'Lincoln Memorial',
  'jefferson-memorial': 'Jefferson Memorial',
  'smithsonian-castle': 'Smithsonian Castle',
  'national-cathedral': 'Washington National Cathedral',
  'loc-jefferson': 'Library of Congress',
};

export function landmarkKind(label: string): 'obelisk' | 'white-house' | 'stone' | null {
  if (!label) return null;
  if (SLUG[label]) return SLUG[label];
  const bare = label.split(' · ')[0] ?? label;
  return NAME[bare] ?? null;
}

/** Card title for an injected mesh label (slug or credited name). */
export function landmarkTitle(label: string): string | null {
  if (!label) return null;
  if (TITLE[label]) return TITLE[label];
  const bare = label.split(' · ')[0] ?? label;
  if (NAME[bare]) return bare;
  return null;
}

export function landmarkIsInjected(name: string): boolean {
  return name.includes('©') || landmarkKind(name) !== null;
}

/** Extra search terms for injected models that may not appear in places.json poi. */
export const LANDMARK_SEARCH_ALIASES: Record<string, string[]> = {
  'Smithsonian Castle': ['smithsonian castle', 'the castle'],
  'Washington National Cathedral': ['national cathedral', 'cathedral'],
  'Library of Congress': ['library of congress', 'loc', 'jefferson building', 'thomas jefferson building'],
};

export interface LandmarkModel {
  name: string;
  x: number;
  z: number;
  r: number;
  h: number;
  credit: string;
}

export interface BuildingPickHit {
  id?: string;
  name: string;
  x: number;
  z: number;
  base: number;
  top: number;
}

/** Nearest city.json model whose footprint contains a scene point. */
export function landmarkModelAt(models: LandmarkModel[], x: number, z: number): LandmarkModel | null {
  let best: LandmarkModel | null = null, bd = 1e9;
  for (const m of models) {
    const d = Math.hypot(m.x - x, m.z - z);
    if (d <= m.r && d < bd) { best = m; bd = d; }
  }
  return best;
}

export function landmarkSearchAliases(title: string): string[] {
  return LANDMARK_SEARCH_ALIASES[title] ?? [];
}

/**
 * Choose a Landmark card for a building ray hit. Returns null when a real named neighbour
 * building should keep its own card.
 */
export function routeLandmarkPick(
  b: BuildingPickHit | null,
  ground: { x: number; z: number } | null,
  models: LandmarkModel[],
  genericName: (n: string) => boolean,
): {
  title: string;
  x: number;
  z: number;
  meshBase: number | null;
  meshTop: number | null;
  modelH: number | null;
  id?: string;
  credit: string;
  hit: boolean;
} | null {
  const credited = b?.name.match(/^(.*) · © (.*)$/);
  if (b && credited) {
    const title = credited[1];
    const cfg = models.find((m) => m.name === title);
    return {
      title,
      x: cfg?.x ?? b.x,
      z: cfg?.z ?? b.z,
      meshBase: b.base,
      meshTop: b.top,
      modelH: cfg?.h ?? null,
      id: b.id,
      credit: credited[2],
      hit: true,
    };
  }
  const onGround = ground ? landmarkModelAt(models, ground.x, ground.z) : null;
  const onBox = b ? landmarkModelAt(models, b.x, b.z) : null;
  const model = onGround ?? onBox;
  if (b && landmarkKind(b.name)) {
    const title = landmarkTitle(b.name) ?? b.name;
    const cfg = models.find((m) => m.name === title);
    return {
      title,
      x: cfg?.x ?? b.x,
      z: cfg?.z ?? b.z,
      meshBase: b.base,
      meshTop: b.top,
      modelH: cfg?.h ?? null,
      id: b.id,
      credit: cfg?.credit ?? 'OpenStreetMap contributors',
      hit: true,
    };
  }
  const slugTitle = b && genericName(b.name) ? landmarkTitle(b.name) : null;
  if (slugTitle) {
    const cfg = models.find((m) => m.name === slugTitle);
    if (cfg) {
      return {
        title: slugTitle,
        x: cfg.x,
        z: cfg.z,
        meshBase: b!.base,
        meshTop: b!.top,
        modelH: cfg.h,
        id: b!.id,
        credit: cfg.credit,
        hit: true,
      };
    }
  }
  if (model && (!b || genericName(b.name) || landmarkKind(b.name) || onGround)) {
    return {
      title: model.name,
      x: model.x,
      z: model.z,
      meshBase: b?.base ?? null,
      meshTop: b?.top ?? null,
      modelH: model.h,
      id: b?.id,
      credit: model.credit,
      hit: !!(b && landmarkKind(b.name)),
    };
  }
  return null;
}

/** True when a map overlay mark should not beat a landmark mesh or footprint under the cursor. */
export function landmarkBlocksOverlay(
  b: BuildingPickHit | null,
  ground: { x: number; z: number } | null,
  models: LandmarkModel[],
  genericName: (n: string) => boolean,
): boolean {
  return routeLandmarkPick(b, ground, models, genericName) != null;
}

/** 1 km tiles that can hold a named model, so the full mesh is requested past the mid-LOD distance. */
export function tilesKeptNear(models: { x: number; z: number; r: number }[]): Set<string> {
  const out = new Set<string>();
  for (const m of models) {
    const east = m.x, north = -m.z, r = m.r + 80;
    for (let tx = Math.floor((east - r) / 1000); tx <= Math.floor((east + r) / 1000); tx++)
      for (let ty = Math.floor((north - r) / 1000); ty <= Math.floor((north + r) / 1000); ty++) out.add(`${tx}_${ty}`);
  }
  return out;
}

/** Scene-space footprints where a far windowed hull must not cover the full mesh. */
export function keepFootprints(models: { x: number; z: number; r: number }[]): [number, number, number, number][] {
  return models.slice(0, 8).map((m) => [m.x, m.z, m.r + 30, m.r + 30]);
}

interface Box { x0: number; y0: number; x1: number; y1: number; z0: number; top: number }

function readBox(info: Int16Array, r: number, ox: number, on: number): Box {
  const o = r * 7;
  return {
    x0: info[o] / 4 + ox, y0: info[o + 1] / 4 + on, x1: info[o + 2] / 4 + ox, y1: info[o + 3] / 4 + on,
    z0: info[o + 4] / 4, top: info[o + 5] / 4,
  };
}

function writeBox(info: Int16Array, r: number, ox: number, on: number, b: Box) {
  const q = (v: number) => Math.max(-32767, Math.min(32767, Math.round(v)));
  const o = r * 7;
  info[o] = q((b.x0 - ox) * 4); info[o + 1] = q((b.y0 - on) * 4);
  info[o + 2] = q((b.x1 - ox) * 4); info[o + 3] = q((b.y1 - on) * 4);
  info[o + 4] = q(b.z0 * 4); info[o + 5] = q(b.top * 4);
}

const isInjectedLandmark = landmarkIsInjected;

/** Shared-floor area of two east/north boxes, in square metres. */
function footprintOverlap(a: Box, b: Box): number {
  const x0 = Math.max(a.x0, b.x0), x1 = Math.min(a.x1, b.x1);
  const y0 = Math.max(a.y0, b.y0), y1 = Math.min(a.y1, b.y1);
  if (x1 <= x0 || y1 <= y0) return 0;
  return (x1 - x0) * (y1 - y0);
}

/** Tight east/north bounds from every vertex tied to a pick record. */
function recordFootprint(info: Int16Array, r: number, pos: Int16Array, ox: number, on: number): Box {
  const box = readBox(info, r, ox, on);
  const ids = vertsIn(pos, ox, on, box, 0.75);
  if (!ids.length) return box;
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const id of ids) {
    const [e, north] = world(pos, id, ox, on);
    x0 = Math.min(x0, e); x1 = Math.max(x1, e);
    y0 = Math.min(y0, north); y1 = Math.max(y1, north);
  }
  return { ...box, x0, y0, x1, y1 };
}

function dropTris(idx: Uint16Array | Uint32Array, drop: Set<number>): number[] {
  const kept: number[] = [];
  for (let t = 0; t + 2 < idx.length; t += 3) {
    const i0 = idx[t], i1 = idx[t + 1], i2 = idx[t + 2];
    if (drop.has(i0) || drop.has(i1) || drop.has(i2)) continue;
    kept.push(i0, i1, i2);
  }
  return kept;
}

/**
 * Where an injected landmark mesh stands, drop any other building record whose
 * footprint still covers it (the windowed shell or an Overture extrusion). Mutates
 * geometry and the pick index so only the credited landmark is rendered and picked.
 */
export function suppressLandmarkOverlaps(
  head: { names?: string[] },
  s: { p?: Int16Array; a?: Uint8Array; i?: Uint16Array | Uint32Array; info?: Int16Array },
  tx: number,
  ty: number,
): boolean {
  const names = head.names, info = s.info, pos = s.p, attr = s.a, idx = s.i;
  if (!names || !info || !pos || !attr || !idx) return false;
  const ox = tx * 1000 + 500, on = ty * 1000 + 500;
  const feet: Box[] = [];
  for (let r = 0, n = info.length / 7; r < n; r++) {
    const nm = names[info[r * 7 + 6]] ?? '';
    if (!isInjectedLandmark(nm)) continue;
    feet.push(recordFootprint(info, r, pos, ox, on));
  }
  if (!feet.length) return false;
  const landmarkVert = new Set<number>();
  for (let r = 0, n = info.length / 7; r < n; r++) {
    const nm = names[info[r * 7 + 6]] ?? '';
    if (!isInjectedLandmark(nm)) continue;
    for (const id of vertsIn(pos, ox, on, readBox(info, r, ox, on), 0.75)) landmarkVert.add(id);
  }
  const dropRec = new Set<number>(), dropVert = new Set<number>();
  for (let r = 0, n = info.length / 7; r < n; r++) {
    const nm = names[info[r * 7 + 6]] ?? '';
    if (isInjectedLandmark(nm)) continue;
    const box = recordFootprint(info, r, pos, ox, on);
    if (!feet.some((f) => footprintOverlap(box, f) > 0.25)) continue;
    dropRec.add(r);
    for (const id of vertsIn(pos, ox, on, readBox(info, r, ox, on), 0.75)) {
      if (!landmarkVert.has(id)) dropVert.add(id);
    }
  }
  const insideFoot = (e: number, n: number, foot: Box) =>
    e >= foot.x0 && e <= foot.x1 && n >= foot.y0 && n <= foot.y1;
  const shellTri = (i0: number, i1: number, i2: number) => {
    const tinted = (id: number) => {
      const t = attr[id * 4 + 3];
      return t === STONE || t === WHITE;
    };
  return !tinted(i0) && !tinted(i1) && !tinted(i2);
  };
  const shellDrop = new Set<number>();
  for (let t = 0; t + 2 < idx.length; t += 3) {
    const i0 = idx[t], i1 = idx[t + 1], i2 = idx[t + 2];
    if (landmarkVert.has(i0) || landmarkVert.has(i1) || landmarkVert.has(i2)) continue;
    if (!shellTri(i0, i1, i2)) continue;
    const p0 = world(pos, i0, ox, on), p1 = world(pos, i1, ox, on), p2 = world(pos, i2, ox, on);
    if (feet.some((f) => insideFoot(p0[0], p0[1], f) || insideFoot(p1[0], p1[1], f) || insideFoot(p2[0], p2[1], f))) {
      shellDrop.add(i0); shellDrop.add(i1); shellDrop.add(i2);
    }
  }
  for (const id of shellDrop) dropVert.add(id);
  const creditedFeet: Box[] = [];
  for (let r = 0, n = info.length / 7; r < n; r++) {
    const nm = names[info[r * 7 + 6]] ?? '';
    if (!nm.includes('©') || !isInjectedLandmark(nm)) continue;
    creditedFeet.push(recordFootprint(info, r, pos, ox, on));
  }
  for (let r = 0, n = info.length / 7; r < n; r++) {
    const nm = names[info[r * 7 + 6]] ?? '';
    if (nm.includes('©') || !landmarkKind(nm)) continue;
    const box = recordFootprint(info, r, pos, ox, on);
    if (!creditedFeet.some((f) => footprintOverlap(box, f) > 0.25)) continue;
    dropRec.add(r);
    for (const id of vertsIn(pos, ox, on, readBox(info, r, ox, on), 0.75)) {
      if (!landmarkVert.has(id)) dropVert.add(id);
    }
  }
  if (!dropRec.size && !shellDrop.size) return false;
  const keptTris = dropTris(idx, dropVert);
  const nextInfo: number[] = [];
  for (let r = 0, n = info.length / 7; r < n; r++) {
    if (dropRec.has(r)) continue;
    nextInfo.push(...info.subarray(r * 7, r * 7 + 7));
  }
  s.i = (pos.length / 4 < 65536 ? Uint16Array : Uint32Array).from(keptTris) as Uint16Array | Uint32Array;
  s.info = Int16Array.from(nextInfo);
  return true;
}

function boundsOf(mesh: Built): Box {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity, z0 = Infinity, top = -Infinity;
  for (let i = 0; i < mesh.east.length; i++) {
    x0 = Math.min(x0, mesh.east[i]); x1 = Math.max(x1, mesh.east[i]);
    y0 = Math.min(y0, mesh.north[i]); y1 = Math.max(y1, mesh.north[i]);
    z0 = Math.min(z0, mesh.up[i]); top = Math.max(top, mesh.up[i]);
  }
  return { x0, y0, x1, y1, z0, top };
}

function world(p: Int16Array, i: number, ox: number, on: number): [number, number, number] {
  const o = i * 4;
  return [p[o] / 16 + ox, on - p[o + 2] / 16, p[o + 1] / 16];
}

function vertsIn(p: Int16Array, ox: number, on: number, box: Box, pad: number): number[] {
  const ids: number[] = [];
  for (let i = 0, n = p.length / 4; i < n; i++) {
    const [e, north, u] = world(p, i, ox, on);
    if (e >= box.x0 - pad && e <= box.x1 + pad && north >= box.y0 - pad && north <= box.y1 + pad && u >= box.z0 - 2 && u <= box.top + 2) ids.push(i);
  }
  return ids;
}

function meanXY(p: Int16Array, ox: number, on: number, ids: number[], pred: (up: number) => boolean, fallback: [number, number]): [number, number] {
  let e = 0, n = 0, k = 0;
  for (const i of ids) {
    const w = world(p, i, ox, on);
    if (!pred(w[2])) continue;
    e += w[0]; n += w[1]; k++;
  }
  return k ? [e / k, n / k] : fallback;
}

const clamp16 = (v: number) => Math.max(-32767, Math.min(32767, v));

/**
 * The Lincoln Memorial Reflecting Pool in pack fc30754c6b. Its water mesh is
 * real, but every vertex sits under the Mall, so the tan land is what you see.
 * East and north are metres in the bake frame.
 */
export const POOL = { e0: -1150, e1: -420, n0: -50, n1: 6, lift: 0.35 };

/** Sit that pool on the terrain. Returns how many vertices moved. */
export function raiseReflectingPool(p: Int16Array, ox: number, on: number, groundAt: (east: number, north: number) => number): number {
  let n = 0;
  for (let i = 0; i < p.length / 4; i++) {
    const o = i * 4;
    const e = p[o] / 16 + ox, north = on - p[o + 2] / 16;
    if (e < POOL.e0 || e > POOL.e1 || north < POOL.n0 || north > POOL.n1) continue;
    p[o + 1] = clamp16(Math.round((groundAt(e, north) + POOL.lift) * 16));
    n++;
  }
  return n;
}

/**
 * Ground on a landmark card, in metres. A click on the landmark uses the mesh
 * base when that base is a real elevation (the Cathedral's is 110.5 m, about 360 ft).
 * A base of 0 is the mesh origin — Capitol, Lincoln, Jefferson — so the card uses
 * the terrain instead of sea level. Any other hit uses the terrain.
 */
export function landmarkGround(hitBase: number | null, hitIsLandmark: boolean, terrain: number): number {
  if (hitIsLandmark && hitBase != null && hitBase > 0.5) return hitBase;
  return terrain;
}

/** Metres of height on a landmark card. The Monument is always the obelisk apex (555 ft), not the rounded 169 m model field. */
export function landmarkHeight(title: string, meshBase: number | null, meshTop: number | null, modelH: number | null): number {
  if (title === 'Washington Monument') return MONUMENT.apex;
  if (meshBase != null && meshTop != null && meshTop > meshBase + 1) return meshTop - meshBase;
  return modelH ?? 0;
}

/**
 * Stand a landmark modelled from zero on the terrain. OpenStreetMap meshes are
 * built from z = 0, and the Mall, Capitol Hill and the White House lawn are
 * 8 to 27 m above that, so a mesh left at the origin is buried to the eaves:
 * the Capitol showed only its dome. The lift is the lowest ground under the
 * mesh's base ring, so no wall floats. A mesh that already carries its
 * elevation (CyberCity3D, or one the bake seated) sits at or above the ground
 * and is left where it is. Returns the lift in metres.
 */
export function seatLandmark(
  pos: Int16Array,
  info: Int16Array,
  rec: number,
  ox: number,
  on: number,
  ids: number[],
  groundAt?: (east: number, north: number) => number,
): number {
  if (!ids.length || !groundAt) return 0;
  let minU = Infinity;
  for (const id of ids) minU = Math.min(minU, world(pos, id, ox, on)[2]);
  let ground = Infinity;
  for (const id of ids) {
    const [e, n, u] = world(pos, id, ox, on);
    if (u <= minU + 1) ground = Math.min(ground, groundAt(e, n));
  }
  if (!Number.isFinite(ground) || ground <= minU + 0.5) return 0;
  const lift = ground - minU;
  for (const id of ids) pos[id * 4 + 1] = clamp16(Math.round(pos[id * 4 + 1] + lift * 16));
  const b = readBox(info, rec, ox, on);
  b.z0 += lift;
  b.top += lift;
  writeBox(info, rec, ox, on, b);
  return lift;
}

/**
 * Repaint named landmarks as plain stone, replace the Monument with the obelisk,
 * and seat meshes modelled from zero on the terrain. Mutates the decoded building tile.
 * Returns whether anything changed.
 */
export function repairLandmarkTile(
  head: { names?: string[] },
  s: { p?: Int16Array; a?: Uint8Array; i?: Uint16Array | Uint32Array; info?: Int16Array },
  tx: number,
  ty: number,
  groundAt?: (east: number, north: number) => number,
): boolean {
  const names = head.names, info = s.info, pos = s.p, attr = s.a, idx = s.i;
  if (!names || !info || !pos || !attr || !idx) return false;
  const ox = tx * 1000 + 500, on = ty * 1000 + 500;
  const drop = new Set<number>();
  const tint: number[] = [];
  let seated = false;
  const built: { mesh: Built; rec: number; base: number; top: number }[] = [];
  for (let r = 0, n = info.length / 7; r < n; r++) {
    const kind = landmarkKind(names[info[r * 7 + 6]] ?? '');
    if (!kind) continue;
    const box = readBox(info, r, ox, on);
    const ids = vertsIn(pos, ox, on, box, 0.75);
    if (kind === 'stone' || kind === 'white-house') {
      if (seatLandmark(pos, info, r, ox, on, ids, groundAt)) seated = true;
      if (kind === 'stone') { tint.push(...ids); continue; }
      // The OpenStreetMap residence (hipped roof, portico, colonnade, chimneys), painted white.
      for (const id of ids) { attr[id * 4] = STYLE_STONE; attr[id * 4 + 3] = WHITE; }
      seated = true;
      continue;
    }
    for (const id of ids) drop.add(id);
    const mid: [number, number] = [(box.x0 + box.x1) / 2, (box.y0 + box.y1) / 2];
    const center = meanXY(pos, ox, on, ids, (z) => z > 140, mid);
    const mesh = obeliskMesh(center[0], center[1]);
    const ground = groundAt?.(center[0], center[1]) ?? 0;
    const b = boundsOf(mesh);
    b.z0 += ground; b.top += ground;
    built.push({ mesh, rec: r, base: ground, top: b.top });
    writeBox(info, r, ox, on, b);
  }
  if (!built.length && !tint.length && !seated) return false;
  if (tint.length) {
    // A few cornice vertices sit just outside the baked box. Paint the whole face, not the neighbour.
    const seed = new Set(tint);
    for (let t = 0; t + 2 < idx.length; t += 3) {
      const i0 = idx[t], i1 = idx[t + 1], i2 = idx[t + 2];
      if (seed.has(i0) || seed.has(i1) || seed.has(i2)) { tint.push(i0, i1, i2); }
    }
    for (const i of tint) if (!drop.has(i)) attr[i * 4 + 3] = STONE;
  }
  if (!built.length) return true;
  let add = 0;
  for (const b of built) add += b.mesh.east.length;
  const start0 = pos.length / 4;
  const p = new Int16Array(pos.length + add * 4);
  const a = new Uint8Array(attr.length + add * 4);
  p.set(pos); a.set(attr);
  const kept: number[] = [];
  const old = idx;
  for (let t = 0; t + 2 < old.length; t += 3) {
    const i0 = old[t], i1 = old[t + 1], i2 = old[t + 2];
    if (drop.has(i0) || drop.has(i1) || drop.has(i2)) continue;
    kept.push(i0, i1, i2);
  }
  let start = start0;
  for (const b of built) {
    const mesh = b.mesh, hByte = Math.min(255, Math.round(b.top - b.base));
    for (let i = 0; i < mesh.east.length; i++) {
      const o = (start + i) * 4;
      p[o] = clamp16(Math.round((mesh.east[i] - ox) * 16));
      p[o + 1] = clamp16(Math.round((mesh.up[i] + b.base) * 16));
      p[o + 2] = clamp16(Math.round(-(mesh.north[i] - on) * 16));
      p[o + 3] = clamp16(Math.round(mesh.up[i] * 8));
      a[o] = STYLE_STONE; a[o + 1] = 140; a[o + 2] = hByte; a[o + 3] = mesh.tint[i];
    }
    for (const k of mesh.idx) kept.push(k + start);
    start += mesh.east.length;
  }
  s.p = p; s.a = a;
  s.i = (start < 65536 ? Uint16Array : Uint32Array).from(kept) as Uint16Array | Uint32Array;
  return true;
}
