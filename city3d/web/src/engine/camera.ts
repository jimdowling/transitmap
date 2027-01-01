import * as THREE from 'three';
import { CITY } from '../../../shared/city.ts';
import { toX, toZ } from '../../../shared/geo.ts';

export interface Pose { x: number; z: number; dist: number; az: number; tilt: number }
const clamp = (v: number, a: number, b: number) => Math.min(b, Math.max(a, v));
const ease = (t: number) => (t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2);

/**
 * Closest the wheel will go. Landmark snaps, rides and saved views share it, so none of them
 * can fly the lens inside a building. The old snap distance was 40 m; the wheel already stopped
 * farther out, and that farther stop is the one limit.
 */
export const MIN_DIST = 220;
/** Touch pans this fraction of a mouse drag, so a long swipe stays in the neighbourhood. */
export const TOUCH_PAN = 0.38;
/** How far a lifted finger coasts. Touch used to multiply the last move by 7. */
export const TOUCH_FLING = 2;
const VFOV = (20 * Math.PI) / 180;
/** Metres of city kept past the edge of the frame, so the ragged tile border stays off screen. */
const EDGE = 900;

export interface Frame { minX: number; maxX: number; minZ: number; maxZ: number }

/** The baked city, in the local metre frame. Pan and zoom are not allowed outside it. */
export function cityFrame(): Frame {
  const b = CITY.bounds, xs = [toX(b.west), toX(b.east)], zs = [toZ(b.north), toZ(b.south)];
  return { minX: Math.min(...xs), maxX: Math.max(...xs), minZ: Math.min(...zs), maxZ: Math.max(...zs) };
}

/** Ground distance from the focus to the far edge of the picture, and out to either side. */
export function groundSpan(dist: number, tiltDeg: number, aspect: number): { along: number; side: number } {
  const tilt = (clamp(tiltDeg, 12, 89) * Math.PI) / 180, vHalf = VFOV / 2;
  const hHalf = Math.atan(Math.tan(vHalf) * clamp(aspect, 0.6, 2.4));
  const H = Math.sin(tilt) * dist, back = Math.cos(tilt) * dist;
  const farA = Math.max(tilt - vHalf, (8 * Math.PI) / 180);
  const nearA = Math.min(tilt + vHalf, Math.PI / 2 - 0.04);
  const far = Math.max(0, H / Math.tan(farA) - back);
  const near = Math.max(0, back - H / Math.tan(Math.max(nearA, 0.25)));
  return { along: Math.max(far, near), side: (H / Math.sin(tilt)) * Math.tan(hHalf) };
}

function footprint(dist: number, tilt: number, az: number, aspect: number): { x: number; z: number } {
  const { along, side } = groundSpan(dist, tilt, aspect), a = (az * Math.PI) / 180;
  const lx = Math.sin(a), lz = -Math.cos(a);
  return { x: Math.abs(lx) * along + Math.abs(lz) * side, z: Math.abs(lz) * along + Math.abs(lx) * side };
}

/** Farthest the lens may sit at this tilt before the frame runs off the city into the gray. */
export function maxDist(tiltDeg: number, aspect: number, az = 0): number {
  const box = cityFrame(), w = box.maxX - box.minX, h = box.maxZ - box.minZ;
  let lo = MIN_DIST, hi = 80000;
  for (let i = 0; i < 24; i++) {
    const mid = (lo + hi) / 2, ext = footprint(mid, tiltDeg, az, aspect);
    if (ext.x * 2 + EDGE * 2 < w && ext.z * 2 + EDGE * 2 < h) lo = mid; else hi = mid;
  }
  return lo;
}

/** True when a ground point lies on the baked city, not past the tile edge. */
export function onCity(x: number, z: number): boolean {
  const b = cityFrame();
  return x > b.minX && x < b.maxX && z > b.minZ && z < b.maxZ;
}

/**
 * Where an activity click should land. A target on the city is framed up close.
 * One past the tiles is not chased to the rim: the lens stays above the city, at a
 * height that still shows it, looking toward where the target actually is.
 */
export function frameActivity(x: number, z: number, from: Pose, aspect: number, close: number): Partial<Pose> {
  if (onCity(x, z)) {
    const c = containFocus(x, z, Math.min(from.dist, close), from.tilt, from.az, aspect);
    return { x: c.x, z: c.z, dist: c.dist };
  }
  const box = cityFrame(), cx = (box.minX + box.maxX) / 2, cz = (box.minZ + box.maxZ) / 2;
  const az = (Math.atan2(x - cx, -(z - cz)) * 180) / Math.PI, tilt = 30;
  const cap = maxDist(tilt, aspect, az), dist = Math.min(cap * 0.72, 6400);
  const aimed = containFocus(x, z, dist, tilt, az, aspect);
  // The clamped aim still sits on the rim. Come most of the way back so the city, not the fog, fills the frame.
  const pull = 0.72;
  const c = containFocus(aimed.x + (cx - aimed.x) * pull, aimed.z + (cz - aimed.z) * pull, aimed.dist, tilt, az, aspect);
  return { x: c.x, z: c.z, dist: c.dist, az, tilt };
}

/** Pull a pose back onto the city. Distance cannot pass the shared minimum or the gray void. */
export function containFocus(x: number, z: number, dist: number, tilt: number, az: number, aspect: number): { x: number; z: number; dist: number } {
  const d = clamp(dist, MIN_DIST, maxDist(tilt, aspect, az)), box = cityFrame(), ext = footprint(d, tilt, az, aspect);
  let minX = box.minX + ext.x + EDGE, maxX = box.maxX - ext.x - EDGE, minZ = box.minZ + ext.z + EDGE, maxZ = box.maxZ - ext.z - EDGE;
  if (minX > maxX) { const c = (box.minX + box.maxX) / 2; minX = maxX = c; }
  if (minZ > maxZ) { const c = (box.minZ + box.maxZ) / 2; minZ = maxZ = c; }
  return { x: clamp(x, minX, maxX), z: clamp(z, minZ, maxZ), dist: d };
}

/**
 * One sample of a two-finger gesture. `zoom` multiplies camera distance (1 means do not zoom).
 * A twist changes the angle and only incidentally the span, so it must not zoom.
 * A real pinch is damped: the old 1:1 ratio turned a short pinch into several times the zoom.
 */
export function gestureStep(prevSpan: number, span: number, prevAng: number, ang: number): { zoom: number; turn: number } {
  let da = ang - prevAng; if (da > Math.PI) da -= 2 * Math.PI; if (da < -Math.PI) da += 2 * Math.PI;
  const raw = prevSpan / Math.max(span, 1), zoomMag = Math.abs(Math.log(Math.max(raw, 1e-6))), rot = Math.abs(da);
  const twisting = rot > 0.05 && rot > zoomMag * 2.5;
  return { zoom: twisting ? 1 : raw ** 0.4, turn: (-da * 180) / Math.PI };
}

/** Long-lens orbit camera: the narrow field of view gives the miniature, near-isometric look. */
export class CameraRig {
  cam = new THREE.PerspectiveCamera(20, 1, 10, 200000);
  /** az: compass bearing the camera looks toward; tilt: degrees above the horizon */
  pose: Pose = { x: 900, z: -300, dist: 6400, az: 318, tilt: 42 };
  goal: Pose = { ...this.pose };
  focus = new THREE.Vector3(); private focusY = 10;
  follow: (() => THREE.Vector3 | null) | null = null;
  onUser: (() => void) | null = null; onFollowLost: (() => void) | null = null;
  private fly: { a: Pose; b: Pose; t: number; T: number; hop: number } | null = null;
  private ptr = new Map<number, { x: number; y: number }>(); private mode: 'pan' | 'rot' | null = null; private grab: THREE.Vector3 | null = null; private pinch = 0; private pinchAng = 0; private vel = { x: 0, z: 0 }; private moved = 0; private grabY = 0;
  private keys = new Set<string>(); drift = 0; private followBlend = 0; private touch = false;
  constructor(private el: HTMLElement, private groundAt: (r: THREE.Ray, o?: THREE.Vector3) => THREE.Vector3 | null, private h: (x: number, z: number) => number) {
    el.addEventListener('pointerdown', (e) => {
      try { el.setPointerCapture(e.pointerId); } catch { /* the gesture still tracks if capture is refused */ }
      this.ptr.set(e.pointerId, { x: e.clientX, y: e.clientY }); this.moved = 0; this.vel.x = this.vel.z = 0;
      if (e.pointerType === 'touch') this.touch = true;
      if (this.ptr.size === 1) { this.mode = e.button === 2 || e.ctrlKey || e.metaKey || e.altKey || e.shiftKey || e.button === 1 || this.follow ? 'rot' : 'pan'; this.grab = this.rayGround(e.clientX, e.clientY); this.grabY = this.grab?.y ?? this.focusY; } else { this.mode = null; const [a, b] = [...this.ptr.values()]; this.pinch = Math.hypot(a.x - b.x, a.y - b.y); this.pinchAng = Math.atan2(b.y - a.y, b.x - a.x); }
    });
    el.addEventListener('pointermove', (e) => {
      const p = this.ptr.get(e.pointerId); if (!p) return; const dx = e.clientX - p.x, dy = e.clientY - p.y; this.moved += Math.abs(dx) + Math.abs(dy);
      if (this.ptr.size === 2) {
        p.x = e.clientX; p.y = e.clientY; const [a, b] = [...this.ptr.values()], d = Math.hypot(a.x - b.x, a.y - b.y), ang = Math.atan2(b.y - a.y, b.x - a.x); this.user(true);
        if (this.pinch > 0) { const step = gestureStep(this.pinch, d, this.pinchAng, ang); this.goal.dist *= step.zoom; this.goal.az += step.turn; }
        this.goal.tilt = clamp(this.goal.tilt + dy * 0.06, 12, 89); this.pinch = d; this.pinchAng = ang; this.keep(); return;
      }
      if (this.moved < 4) return; p.x = e.clientX; p.y = e.clientY;
      if (this.mode === 'rot') { this.user(true); this.goal.az -= dx * 0.28; this.goal.tilt = clamp(this.goal.tilt + dy * 0.2, 12, 89); }
      else if (this.mode === 'pan') {
        // measured on the level the drag started at: re-sampling the terrain under the cursor on every move made the
        // map creep and jump back over hills, and more so on the LiDAR ground
        this.user(); const g = this.rayLevel(e.clientX, e.clientY, this.grabY);
        if (g && this.grab) {
          const k = this.touch ? TOUCH_PAN : 1, mx = (this.grab.x - g.x) * k, mz = (this.grab.z - g.z) * k;
          this.goal.x += mx; this.goal.z += mz; this.pose.x += mx; this.pose.z += mz;
          this.vel.x = this.vel.x * 0.6 + mx * 0.4; this.vel.z = this.vel.z * 0.6 + mz * 0.4;
          // take a new grab after a reduced move, or the next event would make up the difference and undo the damping
          this.keep(); this.pose.x = this.goal.x; this.pose.z = this.goal.z; this.place(); this.grab = this.rayLevel(e.clientX, e.clientY, this.grabY);
        } else this.grab = g;
      }
    });
    const up = (e: PointerEvent) => {
      const fling = this.touch ? TOUCH_FLING : 7;
      if (this.ptr.delete(e.pointerId) && this.mode === 'pan' && this.moved > 4) { this.goal.x += this.vel.x * fling; this.goal.z += this.vel.z * fling; }
      this.mode = null; if (this.ptr.size === 0) this.touch = false; else if (this.ptr.size === 1) { const [p] = this.ptr.values(); this.mode = 'pan'; this.grab = this.rayGround(p.x, p.y); this.grabY = this.grab?.y ?? this.focusY; }
    };
    el.addEventListener('pointerup', up); el.addEventListener('pointercancel', up); el.addEventListener('contextmenu', (e) => e.preventDefault());
    el.addEventListener('wheel', (e) => {
      e.preventDefault(); this.user(true); const k = Math.exp(clamp(e.deltaY * (e.deltaMode ? 18 : 1), -240, 240) * (e.ctrlKey ? 0.006 : 0.0016));
      const cap = maxDist(this.goal.tilt, this.cam.aspect || 1, this.goal.az), nd = clamp(this.goal.dist * k, MIN_DIST, cap), f = nd / this.goal.dist;
      if (!this.follow) { const g = this.rayGround(e.clientX, e.clientY); if (g && g.distanceTo(this.focus) < this.goal.dist * 1.5) { this.goal.x += (g.x - this.goal.x) * (1 - f); this.goal.z += (g.z - this.goal.z) * (1 - f); } } this.goal.dist = nd; this.keep();
    }, { passive: false });
    addEventListener('keydown', (e) => {
      if ((e.target as HTMLElement).closest?.('input,textarea')) return; if (e.metaKey || e.ctrlKey) return;
      const k = e.key.toLowerCase(); if (k === 'r' || k === '0' || k === 'home') return; this.keys.add(k);
    });
    addEventListener('keyup', (e) => this.keys.delete(e.key.toLowerCase())); addEventListener('blur', () => this.keys.clear());
  }
  get wasDrag() { return this.moved > 6; }
  private user(keepFollow = false) { this.fly = null; this.drift = 0; if (!keepFollow && this.follow) { this.follow = null; this.onFollowLost?.(); } this.onUser?.(); }
  private keep() { const c = containFocus(this.goal.x, this.goal.z, this.goal.dist, this.goal.tilt, this.goal.az, this.cam.aspect || 1); this.goal.x = c.x; this.goal.z = c.z; this.goal.dist = c.dist; }
  ray(cx: number, cy: number) { const r = this.el.getBoundingClientRect(), v = new THREE.Vector2(((cx - r.left) / r.width) * 2 - 1, -((cy - r.top) / r.height) * 2 + 1), rc = new THREE.Raycaster(); rc.setFromCamera(v, this.cam); return rc.ray; }
  private rayGround(cx: number, cy: number) { return this.groundAt(this.ray(cx, cy), new THREE.Vector3()); }
  /** Where the cursor's ray crosses the horizontal plane at height y, or null when it points at or above it. */
  private rayLevel(cx: number, cy: number, y: number) { const r = this.ray(cx, cy); if (r.direction.y > -0.01) return null; const t = (y - r.origin.y) / r.direction.y; return t > 0 ? r.origin.clone().addScaledVector(r.direction, t) : null; }
  flyTo(p: Partial<Pose>, T?: number) {
    const a = { ...this.pose }, b = { ...this.goal, ...p }; b.az = a.az + ((((b.az - a.az) % 360) + 540) % 360) - 180;
    const c = containFocus(b.x, b.z, b.dist, b.tilt, b.az, this.cam.aspect || 1); b.x = c.x; b.z = c.z; b.dist = c.dist;
    const d = Math.hypot(b.x - a.x, b.z - a.z), hop = Math.max(0, d * 1.1 - Math.max(a.dist, b.dist)) * 0.8;
    this.follow = null; this.fly = { a, b, t: 0, T: T ?? clamp(0.9 + Math.log10(1 + d / 400) * 0.9, 0.9, 4), hop }; this.goal = { ...b };
  }
  startFollow(fn: () => THREE.Vector3 | null) { this.follow = fn; this.fly = null; this.followBlend = 0; }
  snap(p: Partial<Pose>) {
    Object.assign(this.pose, p); Object.assign(this.goal, p); this.fly = null;
    const c = containFocus(this.pose.x, this.pose.z, this.pose.dist, this.pose.tilt, this.pose.az, this.cam.aspect || 1);
    this.pose.x = this.goal.x = c.x; this.pose.z = this.goal.z = c.z; this.pose.dist = this.goal.dist = c.dist;
  }
  private place() {
    const p = this.pose, t = (p.tilt * Math.PI) / 180, a = (p.az * Math.PI) / 180; this.focus.set(p.x, this.focusY, p.z);
    this.cam.position.set(p.x - Math.sin(a) * Math.cos(t) * p.dist, this.focusY + Math.sin(t) * p.dist, p.z + Math.cos(a) * Math.cos(t) * p.dist); this.cam.up.set(0, 1, 0);
    this.cam.lookAt(this.focus); this.cam.near = Math.max(8, p.dist * 0.12); this.cam.far = Math.max(16000, p.dist * (p.tilt < 25 ? 9 : 5) + 12000); this.cam.updateProjectionMatrix(); this.cam.updateMatrixWorld(true);
  }
  update(dt: number) {
    const g = this.goal, p = this.pose;
    if (this.keys.size) {
      const K = (k: string) => this.keys.has(k), s = g.dist * 0.42 * dt, a = (g.az * Math.PI) / 180, fw = (K('arrowup') || K('w') ? 1 : 0) - (K('arrowdown') || K('s') ? 1 : 0), rt = (K('arrowright') || K('d') ? 1 : 0) - (K('arrowleft') || K('a') ? 1 : 0);
      if (fw || rt) { this.user(); g.x += (Math.sin(a) * fw + Math.cos(a) * rt) * s; g.z += (-Math.cos(a) * fw + Math.sin(a) * rt) * s; }
      const ro = (K('q') ? 1 : 0) - (K('e') ? 1 : 0); if (ro) { this.user(true); g.az += ro * 55 * dt; }
      const ti = (K('y') ? 1 : 0) - (K('f') ? 1 : 0); if (ti) { this.user(true); g.tilt = clamp(g.tilt + ti * 34 * dt, 12, 89); }
      const zo = (K('-') || K('_') ? 1 : 0) - (K('=') || K('+') ? 1 : 0); if (zo) { this.user(true); g.dist *= Math.exp(zo * dt * 1.4); }
    }
    if (this.drift) g.az += this.drift * dt;
    if (this.fly) {
      const f = this.fly; f.t = Math.min(1, f.t + dt / f.T); const e = ease(f.t), L = (a: number, b: number) => a + (b - a) * e; p.x = L(f.a.x, f.b.x); p.z = L(f.a.z, f.b.z); p.az = L(f.a.az, f.b.az); p.tilt = L(f.a.tilt, f.b.tilt); p.dist = Math.exp(L(Math.log(Math.max(f.a.dist, MIN_DIST)), Math.log(Math.max(f.b.dist, MIN_DIST)))) + Math.sin(f.t * Math.PI) ** 2 * f.hop; if (f.t >= 1) this.fly = null; else Object.assign(g, f.b);
    } else {
      if (this.follow) { const v = this.follow(); if (!v) { this.follow = null; this.onFollowLost?.(); } else { g.x = v.x; g.z = v.z; this.followBlend = Math.min(1, this.followBlend + dt * 0.7); } }
      this.keep();
      const k = 1 - Math.exp(-dt * 9), kp = this.follow ? 1 - Math.exp(-dt * (2 + 10 * this.followBlend)) : this.mode === 'pan' ? 1 : 1 - Math.exp(-dt * 6); p.x += (g.x - p.x) * kp; p.z += (g.z - p.z) * kp; p.dist *= Math.exp((Math.log(g.dist) - Math.log(Math.max(p.dist, MIN_DIST))) * k); p.az += (g.az - p.az) * k; p.tilt += (g.tilt - p.tilt) * k;
    }
    const held = containFocus(p.x, p.z, p.dist, p.tilt, p.az, this.cam.aspect || 1); p.x = held.x; p.z = held.z; p.dist = held.dist;
    const gy = containFocus(g.x, g.z, g.dist, g.tilt, g.az, this.cam.aspect || 1); g.x = gy.x; g.z = gy.z; g.dist = gy.dist;
    // the height eases to the ground below, but not mid-drag: moving the camera up or down under a held cursor shifts the
    // point being dragged, which read as the map shaking
    const fy = this.follow?.()?.y ?? Math.max(0, this.h(p.x, p.z)); if (this.mode !== 'pan') this.focusY += (fy - this.focusY) * (1 - Math.exp(-dt * 4)); this.place();
  }
  resize(w: number, h: number) { this.cam.aspect = w / h; this.place(); }
}
