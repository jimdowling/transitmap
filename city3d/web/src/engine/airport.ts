import * as THREE from 'three';
import type { RunwayPair } from '../../../shared/city.ts';
import { toX, toZ } from '../../../shared/geo.ts';
import { U } from './env.ts';

/**
 * Airfield lighting from the runway thresholds in city.json (airport.runways). Nothing is baked: a city that lists its
 * runways gets them, one that does not gets none.
 *
 *   approach   a 720 m bar of white lights out from each threshold, with a strobe running in toward it
 *   threshold  a green bar across the landing end, red facing the runway from the far end
 *   edge       white every 60 m, amber over the last 600 m of the landing run
 *   centreline white every 30 m, red then red and white over the last 900 m
 *
 * The pattern follows FAA AC 150/5340-30, simplified. It is a picture of an airfield at night, not a navigational one.
 */
export interface Light { x: number; z: number; r: number; g: number; b: number; strobe: number }
export const RUNWAY_HALF_WIDTH = 23;

const WHITE = [1, 0.95, 0.85], AMBER = [1, 0.62, 0.18], GREEN = [0.25, 1, 0.45], RED = [1, 0.12, 0.08];
const put = (out: Light[], x: number, z: number, c: number[], strobe = -1) => out.push({ x, z, r: c[0], g: c[1], b: c[2], strobe });

/** Runway ends in metres: [x, z] of each threshold, x east and z south, as the scene uses them. */
export function runwayEnds(runways: RunwayPair[]) {
  return runways.map(([a, alat, alon, b, blat, blon]) => ({ a, b, ax: toX(alon), az: toZ(alat), bx: toX(blon), bz: toZ(blat) }));
}

/** Every light for these runways. Pure, so it can be tested without a scene. */
export function runwayLights(runways: RunwayPair[], half = RUNWAY_HALF_WIDTH): Light[] {
  const out: Light[] = [];
  for (const { ax, az, bx, bz } of runwayEnds(runways)) {
    const len = Math.hypot(bx - ax, bz - az); if (len < 200) continue;
    const ux = (bx - ax) / len, uz = (bz - az) / len, nx = -uz, nz = ux;
    const at = (s: number, o: number): [number, number] => [ax + ux * s + nx * o, az + uz * s + nz * o];
    // edge lights, both sides; amber in the last 600 m seen from either end, so both landing directions
    for (let s = 0; s <= len + 0.1; s += 60) for (const side of [-1, 1]) { const c = s < 600 || s > len - 600 ? AMBER : WHITE; put(out, ...at(s, side * half), c); }
    // centreline
    for (let s = 30; s < len - 29; s += 30) { const left = Math.min(s, len - s); put(out, ...at(s, 0), left < 300 ? RED : left < 900 && (s / 30) % 2 ? RED : WHITE); }
    // each end: threshold bar (green out), end bar (red in), approach lights with a strobe sequence
    for (const [s0, dir] of [[0, -1], [len, 1]] as const) {
      for (let o = -half; o <= half + 0.1; o += 3) { put(out, ...at(s0 + dir * 1.5, o), GREEN); put(out, ...at(s0 - dir * 1.5, o), RED); }
      for (let k = 1; k <= 24; k++) {
        const s = s0 + dir * k * 30;
        for (const o of [-6, -3, 0, 3, 6]) put(out, ...at(s, o), WHITE);
        if (k >= 10) put(out, ...at(s, 0), WHITE, (24 - k) / 15);
      }
      // a crossbar 300 m out
      for (let o = -15; o <= 15.1; o += 3) put(out, ...at(s0 + dir * 300, o), WHITE);
    }
  }
  return out;
}

/**
 * One Points mesh for the whole airfield. `groundAt` gives the terrain height under a point. Brightness follows the
 * street lamps (uLamps), so the field lights up at dusk with the rest of the city.
 */
export function airportLights(runways: RunwayPair[] | undefined, groundAt: (x: number, z: number) => number): THREE.Points | null {
  const L = runways?.length ? runwayLights(runways) : [];
  if (!L.length) return null;
  const pos = new Float32Array(L.length * 3), col = new Float32Array(L.length * 4);
  L.forEach((l, i) => { pos.set([l.x, groundAt(l.x, l.z) + 0.6, l.z], i * 3); col.set([l.r, l.g, l.b, l.strobe], i * 4); });
  const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.BufferAttribute(pos, 3)); g.setAttribute('col', new THREE.BufferAttribute(col, 4));
  const m = new THREE.ShaderMaterial({
    uniforms: { ...U }, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
    vertexShader: /* glsl */ `uniform float uPx,uTime,uLamps; attribute vec4 col; varying vec3 vC; varying float vA;
      void main(){ vec4 mv=modelViewMatrix*vec4(position,1.); gl_Position=projectionMatrix*mv; gl_Position.z-=.0004*gl_Position.w;
        float s=1.6/(uPx*-mv.z); float k=1.;
        if(col.a>=0.){ float t=fract(uTime*2.); k=.25+exp(-pow((t-col.a)*30.,2.))*2.5; }
        gl_PointSize=clamp(s*(col.a>=0.?1.5:1.),1.4,10.); vC=col.rgb; vA=min(1.,s/1.4)*k*smoothstep(.02,.4,uLamps); }`,
    fragmentShader: /* glsl */ `precision highp float; varying vec3 vC; varying float vA;
      void main(){ vec2 p=gl_PointCoord*2.-1.; float d=dot(p,p); if(d>1.) discard; gl_FragColor=vec4(vC*(exp(-d*6.)*1.1+exp(-d*30.)*2.6)*vA,1.); }`,
  });
  const pts = new THREE.Points(g, m); pts.frustumCulled = false; pts.renderOrder = 31; pts.userData.lamp = true;
  return pts;
}
