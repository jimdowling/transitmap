/**
 * The 3D Stockholm of Transitmap: the Living Boston / Living DC engine with SL's live vehicles in it.
 * The page (app/static/map3d.js) owns every word and button; this file owns the picture and the camera.
 */
import { Engine, SoftwareOnly } from './engine/engine.ts';
import { onCity } from './engine/camera.ts';
import { isPhone } from './engine/device.ts';
import { U } from './engine/env.ts';
import { applySky, phenology } from './engine/sky.ts';
import { Fleet, type Track } from './live/fleet.ts';
import type { Entity, EntityKind } from '../../shared/model.ts';
import { CITY } from '../../shared/city.ts';
import { toLat, toLon, toX, toZ } from '../../shared/geo.ts';

export interface Vehicle { id: string; mode: string; line: string; lat: number; lon: number; seen: number; destination: string; direction?: number | null; color: string }
/** Why following ended: the visitor moved away, the vehicle left the feed, or it drove off the model. */
export type Ended = 'user' | 'gone' | 'outside';
/** The sky over the city: as it is now, or a chosen day or night. */
export type Light = 'now' | 'day' | 'night';
export interface Options {
  onPick(id: string | null): void;
  onEnd(why: Ended): void;
  onLoad(share: number): void;
  onLost(): void;
  /** for checks on a machine without a graphics card */ software?: boolean;
}

/** The moments whose sky stands for day and night: a June morning with the sun at about 45 degrees, and a January evening with a full moon. */
const SKY = { day: Date.UTC(2027, 5, 15, 8, 30), night: Date.UTC(2027, 0, 22, 20) };
const KIND: Record<string, EntityKind> = { bus: 'bus', metro: 'subway', tram: 'lightrail', train: 'commuter', ferry: 'ferry' };
/** cars drawn per train: a full metro train is about 140 m, and a model car is 20 m */
const CARS: Record<string, number> = { metro: 7, tram: 2 };
const smooth = (a: number, b: number, x: number) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };
const turn = (from: number, to: number) => ((((to - from) % 360) + 540) % 360) - 180;
const clock = new Intl.DateTimeFormat('en-GB', { timeZone: CITY.tz, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
const hour = (ms: number) => { const [h, m] = clock.format(ms).split(':').map(Number); return h + m / 60; };

export const covers = (lat: number, lon: number) => onCity(toX(lon), toZ(lat));

export class City3D {
  private en: Engine; private fleet: Fleet; private missed = new Map<string, number>();
  private followed: string | null = null; private held = 0; private skyAt = 0; private loaded = false; private shown: Light = 'now';
  constructor(canvas: HTMLCanvasElement, private o: Options) {
    const en = (this.en = new Engine(canvas, o.software)); this.fleet = new Fleet(en);
    en.setQuality('auto'); U.uTrafficOn.value = 0;
    en.rig.snap(isPhone() ? CITY.view.openPhone ?? CITY.view.open : CITY.view.open);
    en.rig.onFollowLost = () => this.end(this.followed && this.fleet.tracks.has(this.followed) ? 'user' : 'gone');
    en.onFrame.push((dt, now) => this.frame(dt, now));
    canvas.addEventListener('pointermove', (e) => { if (e.buttons && en.rig.wasDrag) this.held = performance.now() + 8000; });
    canvas.addEventListener('click', (e) => {
      if (en.rig.wasDrag) return;
      const r = canvas.getBoundingClientRect(), t = this.fleet.pick(e.clientX - r.left, e.clientY - r.top, en.rig.cam, canvas.clientWidth, canvas.clientHeight, 24);
      if (!this.followed) this.fleet.selected = t?.e.id ?? null;
      o.onPick(t?.e.id ?? null);
    });
    canvas.addEventListener('webglcontextlost', (e) => { e.preventDefault(); en.manual = true; o.onLost(); });
  }
  async load() {
    this.o.onLoad(0.1); await this.en.city.init(() => this.o.onLoad(0.3)); await this.fleet.load();
    this.o.onLoad(0.5); this.sky(); this.en.start();
  }
  private frame(dt: number, now: number) {
    if (now - this.skyAt > 20000) this.sky(now);
    const t = this.followed ? this.fleet.tracks.get(this.followed) : undefined;
    if (t) {
      const rig = this.en.rig;
      if (!onCity(t.x, t.z)) { rig.follow = null; this.end('outside'); }
      // the camera sits behind the vehicle and turns with it, until a finger takes it for a while
      else if (now > this.held) rig.goal.az = rig.pose.az + turn(rig.pose.az, t.hd) * Math.min(1, dt * 14);
    }
    // in a tunnel the streets go faint, so that the train stays in sight
    const under = t?.u === 1 ? 1 : 0; this.fleet.xray = under;
    U.uXray.value += (under - U.uXray.value) * (1 - Math.exp(-dt * 4));
    this.fleet.update(now, dt, 0);
    if (!this.loaded) { const n = this.en.city.stats().tiles; this.loaded = this.en.city.loadedOnce; this.o.onLoad(this.loaded ? 1 : 0.5 + 0.49 * Math.min(1, n / 60)); }
  }
  private sky(now = performance.now()) {
    this.skyAt = now; const ms = this.shown === 'now' ? Date.now() : SKY[this.shown], s = applySky(ms, { cloud: 0.3, visibilityM: 16000 }, { ...phenology(Date.now()), snow: 0, wet: 0 }), en = this.en;
    en.night = s.night; en.soft = 1 - smooth(-1, 9, s.alt); U.uHour.value = hour(ms);
    en.exposure = 1.16 + 0.55 * (1 - smooth(2, 30, s.alt)) + 0.2 * smooth(0, -10, s.alt) + 0.3 * smooth(-6, 1, s.alt) * (1 - smooth(6, 18, s.alt));
  }
  /** One reading of the live feed. A vehicle absent from three readings in a row is taken out, or at once when the page changed what it shows. */
  update(vehicles: Vehicle[], atOnce = false) {
    const here = new Set<string>();
    for (const v of vehicles) {
      if (!covers(v.lat, v.lon) && v.id !== this.followed) continue;
      here.add(v.id); this.missed.delete(v.id);
      const e: Entity = { id: v.id, kind: KIND[v.mode] ?? 'bus', source: 'sl', label: v.line, lat: v.lat, lon: v.lon, t: v.seen * 1000, basis: 'observed', props: { route: `${v.mode}-${v.line}`, dir: v.direction ?? undefined, color: v.color, cars: CARS[v.mode] ?? 1 } };
      this.fleet.set(e);
    }
    for (const id of [...this.fleet.tracks.keys()]) if (!here.has(id)) { const n = (this.missed.get(id) ?? 0) + 1; if (atOnce || n >= 3) { this.missed.delete(id); this.fleet.drop(id); } else this.missed.set(id, n); }
  }
  follow(id: string): boolean {
    const t = this.fleet.tracks.get(id), rig = this.en.rig; if (!t || !onCity(t.x, t.z)) return false;
    const close = this.near(t);
    if (Math.hypot(t.x - rig.pose.x, t.z - rig.pose.z) > 2500) rig.snap({ x: t.x, z: t.z, dist: close.dist * 4, az: t.hd, tilt: 46 });
    this.followed = id; this.fleet.selected = id; this.held = 0;
    rig.startFollow(() => this.fleet.pos(id)); rig.goal.dist = close.dist; rig.goal.tilt = close.tilt; return true;
  }
  private near(t: Track) { return t.kind === 'ferry' ? { dist: 420, tilt: 24 } : t.kind === 'subway' ? { dist: 420, tilt: 38 } : t.kind === 'lightrail' ? { dist: 260, tilt: 42 } : { dist: 190, tilt: 42 }; }
  private end(why: Ended) { if (!this.followed) return; this.followed = null; this.o.onEnd(why); }
  /** Turn a vehicle that has not moved yet towards its next stop: the feed gives no heading. */
  aim(id: string, lat: number, lon: number) {
    const t = this.fleet.tracks.get(id); if (!t) return; const x = toX(lon), z = toZ(lat);
    if (Math.hypot(x - t.x, z - t.z) < 40) return;
    if (t.path) { const [s, off] = t.path.project(x, z); if (off < 250 && Math.abs(s - t.s) > 30) t.sgn = Math.sign(s - t.s); }
    else if (Math.hypot(t.x1 - t.x0, t.z1 - t.z0) <= 8) t.hd = Math.atan2(x - t.x, t.z - z) * 57.2958;
  }
  /** Stop following and stay where the camera is. */
  release() { this.followed = null; this.fleet.selected = null; this.en.rig.follow = null; }
  /** The whole city from above. */
  overview() { this.release(); this.en.rig.flyTo(isPhone() ? CITY.view.openPhone ?? CITY.view.open : CITY.view.open); }
  lookAt(lat: number, lon: number, dist = 1800) { if (covers(lat, lon)) { this.release(); this.en.rig.snap({ x: toX(lon), z: toZ(lat), dist, tilt: 38 }); } }
  centre() { const p = this.en.rig.pose; return { lat: toLat(p.z), lon: toLon(p.x), dist: p.dist }; }
  where(id: string) { const t = this.fleet.tracks.get(id); return t ? { lat: toLat(t.z), lon: toLon(t.x), heading: t.hd, onLine: !!t.path, underground: t.u === 1 } : null; }
  /** Only the sky and the lamps change: the trees keep today's season, and the vehicles stay live. */
  set light(v: Light) { this.shown = v; this.sky(); }
  set paused(v: boolean) { this.en.manual = v; }
  diag() { return this.en.diag(); }
}

/** Throws an error whose message is 'software' without a graphics card, or 'webgl' without WebGL 2. */
export async function open(canvas: HTMLCanvasElement, o: Options): Promise<City3D> {
  let c: City3D;
  try { c = new City3D(canvas, o); } catch (e) { throw new Error(e instanceof SoftwareOnly ? 'software' : 'webgl'); }
  await c.load(); return c;
}
