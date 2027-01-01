import * as THREE from 'three';
import { CENTER } from '../../../shared/model.ts';
import { U } from './env.ts';
import { CITY } from '../../../shared/city.ts';

/** A city's `look.grade.haze` scales distance fog: below 1 the far city stays clearer. */
const HAZE = CITY.look?.grade?.haze ?? 1;

const R = Math.PI / 180;
/** Low-precision solar/lunar ephemeris (better than 0.1° sun, ~0.5° moon). */
export function sunMoon(ms: number, lat: number = CENTER.lat, lon: number = CENTER.lon) {
  const d = ms / 86400000 - 10957.5, g = (357.529 + 0.98560028 * d) * R, q = 280.459 + 0.98564736 * d, L = (q + 1.915 * Math.sin(g) + 0.02 * Math.sin(2 * g)) * R, e = (23.439 - 0.00000036 * d) * R;
  const lst = ((18.697374558 + 24.06570982441908 * d) * 15 + lon) * R, hz = (ra: number, dec: number) => { const H = lst - ra, f = lat * R, alt = Math.asin(Math.sin(f) * Math.sin(dec) + Math.cos(f) * Math.cos(dec) * Math.cos(H)), az = Math.atan2(-Math.sin(H), Math.tan(dec) * Math.cos(f) - Math.sin(f) * Math.cos(H)); return { alt: alt / R, az: ((az / R) % 360 + 360) % 360 }; };
  const eq = (lam: number, b: number) => [Math.atan2(Math.sin(lam) * Math.cos(e) - Math.tan(b) * Math.sin(e), Math.cos(lam)), Math.asin(Math.sin(b) * Math.cos(e) + Math.cos(b) * Math.sin(e) * Math.sin(lam))] as const;
  const ml = 218.316 + 13.176396 * d, mm = (134.963 + 13.064993 * d) * R, mf = (93.272 + 13.22935 * d) * R, ll = (ml + 6.289 * Math.sin(mm)) * R, mb = 5.128 * Math.sin(mf) * R; let ph = ((ll - L) / (2 * Math.PI)) % 1; if (ph < 0) ph += 1;
  return { sun: hz(...eq(L, 0)), moon: hz(...eq(ll, mb)), phase: ph, illum: (1 - Math.cos(ph * 2 * Math.PI)) / 2 };
}
const dir = (alt: number, az: number, o: THREE.Vector3) => o.set(Math.cos(alt * R) * Math.sin(az * R), Math.sin(alt * R), -Math.cos(alt * R) * Math.cos(az * R));
const S = (a: number, b: number, x: number) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };

export interface WeatherLike { tempC?: number; cloud?: number; precipMmH?: number; snowMmH?: number; snowDepthM?: number; visibilityM?: number; windMps?: number; windDir?: number; wx?: string }
/** A keyframe palette by solar altitude, then bent by the actual weather. */
const KEYS: { a: number; sun: number[]; sky: number[]; gnd: number[]; hor: number[]; zen: number[] }[] = [
  { a: -20, sun: [0, 0, 0], sky: [0.014, 0.021, 0.042], gnd: [0.016, 0.014, 0.016], hor: [0.020, 0.026, 0.046], zen: [0.004, 0.008, 0.020] },
  { a: -11, sun: [0, 0, 0], sky: [0.024, 0.035, 0.070], gnd: [0.024, 0.023, 0.032], hor: [0.060, 0.064, 0.115], zen: [0.012, 0.022, 0.058] },
  { a: -5, sun: [0.10, 0.055, 0.07], sky: [0.085, 0.115, 0.215], gnd: [0.05, 0.043, 0.055], hor: [0.46, 0.27, 0.25], zen: [0.05, 0.09, 0.22] },
  { a: -0.5, sun: [2.1, 0.86, 0.36], sky: [0.12, 0.165, 0.30], gnd: [0.12, 0.085, 0.075], hor: [0.95, 0.5, 0.3], zen: [0.11, 0.2, 0.44] },
  { a: 4, sun: [4.2, 2.05, 0.92], sky: [0.185, 0.235, 0.295], gnd: [0.185, 0.135, 0.100], hor: [0.98, 0.70, 0.49], zen: [0.22, 0.36, 0.58] },
  { a: 12, sun: [3.5, 2.45, 1.55], sky: [0.31, 0.37, 0.46], gnd: [0.22, 0.19, 0.17], hor: [0.90, 0.80, 0.68], zen: [0.28, 0.47, 0.70] },
  { a: 28, sun: [2.95, 2.48, 1.92], sky: [0.38, 0.46, 0.56], gnd: [0.27, 0.245, 0.215], hor: [0.80, 0.85, 0.88], zen: [0.28, 0.51, 0.77] },
  { a: 60, sun: [2.7, 2.46, 2.1], sky: [0.45, 0.55, 0.66], gnd: [0.30, 0.28, 0.25], hor: [0.78, 0.86, 0.92], zen: [0.26, 0.50, 0.78] },
];
export interface SkyState { alt: number; night: number; sunAlt: number; phase: number }
export function applySky(ms: number, w: WeatherLike, season: { leaf: number; autumn: number; spring: number; grass: number; snow: number; wet: number }): SkyState {
  const { sun, moon, illum, phase } = sunMoon(ms), a = sun.alt; let i = 0; while (i < KEYS.length - 2 && KEYS[i + 1].a < a) i++;
  const k0 = KEYS[i], k1 = KEYS[i + 1], t = Math.min(1, Math.max(0, (a - k0.a) / (k1.a - k0.a))), mix = (n: 'sun' | 'sky' | 'gnd' | 'hor' | 'zen') => k0[n].map((v, j) => v + (k1[n][j] - v) * t);
  const cl = Math.min(1, w.cloud ?? 0.25), ov = S(0.55, 1, cl), thick = Math.max(ov, Math.min(1, (w.precipMmH ?? 0) * 0.35)), s = mix('sun'), sk = mix('sky'), gd = mix('gnd'), ho = mix('hor'), ze = mix('zen');
  const day = S(-4, 10, a), lum = (c: number[]) => c[0] * 0.3 + c[1] * 0.59 + c[2] * 0.11, gray = (c: number[], k: number, m = 1) => { const l = lum(c); return c.map((v, j) => (v + (l * [0.96, 1, 1.05][j] - v) * k) * m); };
  // the visible disc shifts lower in the sky get a floor so shadows stay long but readable
  dir(Math.max(a, 3.2), sun.az, U.uSunDir.value); const sunK = 1 - thick * 0.86; U.uSunCol.value.fromArray(gray(s, thick * 0.8, sunK));
  const skB = 1 + thick * 0.5 * day; U.uSkyCol.value.fromArray(gray(sk, thick * 0.75, skB)); U.uGndCol.value.fromArray(gray(gd, thick * 0.6, 1 + thick * 0.25)); U.uHorizon.value.fromArray(gray(ho, thick * 0.85, 1 - thick * 0.2)); U.uZenith.value.fromArray(gray(ze, thick * 0.85, 1 + thick * 0.2 * day));
  /* at twilight the distance goes blue, not pink, so warm light in the foreground stands against it */ const tw = 0.34 * S(9, 1, a) * S(-12, -4, a);
  const fogc = gray(ho, thick * 0.8 + 0.1, 0.92 - thick * 0.12).map((v, j) => v * (0.72 - tw) + ze[j] * (0.28 + tw)); U.uFogCol.value.fromArray(fogc);
  const vis = w.visibilityM ?? 16000; U.uHaze.value = Math.min(0.9, S(9000, 400, vis) * 0.85 + (w.wx === 'fog' ? 0.15 : 0)); U.uFogDen.value = (0.000016 + S(12000, 500, vis) * 0.00022 + thick * 0.000008) * HAZE;
  dir(moon.alt, moon.az, U.uMoonDir.value); U.uMoon.value = S(-2, 12, moon.alt) * illum * (1 - thick * 0.9) * (1 - day);
  const lampThr = S(3.5, -3.5, a + (thick > 0.6 ? -2.5 : 0)); /* the city lights up through sunset, earlier under heavy cloud */ U.uLamps.value = lampThr; U.uNight.value = S(0, -10, a); U.uCloud.value = cl;
  U.uLeaf.value = season.leaf; U.uAutumn.value = season.autumn; U.uSpring.value = season.spring; U.uGrass.value = season.grass; U.uSnow.value = season.snow; U.uWet.value = season.wet;
  U.uWave.value = Math.min(1, (w.windMps ?? 3) / 13); const wd = ((w.windDir ?? 230) + 180) * R; U.uWind.value.set(Math.sin(wd), -Math.cos(wd));
  return { alt: a, night: U.uNight.value, sunAlt: a, phase };
}
/** Phenology for a northern temperate city (tuned on Boston) by day of year (leaf-out late April, peak colour ~Oct 20, bare by late November). */
export function phenology(ms: number) {
  const d = new Date(ms), doy = (Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()) - Date.UTC(d.getUTCFullYear(), 0, 1)) / 864e5 + 1;
  const out = S(108, 140, doy), fall = 1 - S(298, 332, doy);
  return { leaf: Math.max(0.0, Math.min(out, fall)), autumn: S(262, 292, doy), spring: S(104, 118, doy) * (1 - S(125, 148, doy)), grass: Math.min(S(88, 122, doy), 1 - S(305, 345, doy) * 0.85) };
}
