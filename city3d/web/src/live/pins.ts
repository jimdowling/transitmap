import * as THREE from 'three';
import { U } from '../engine/env.ts';

/** Pins over the vehicles when the city is seen from far away: a vehicle is then a few pixels long, too small to see or to tap. */
const SIZE = 22, SIDE = 16, CELL = 64;
/** 0 while the vehicles are large enough to be seen themselves, 1 where the pins stand for them. */
export const pinAlpha = (mpp: number) => Math.min(1, Math.max(0, (mpp - 1) / 0.7));

const VERT = `attribute vec4 col; attribute vec2 pin; uniform vec2 uRes; uniform float uPin; varying vec4 vC; varying vec2 vCell;
void main(){ vC=col; vCell=vec2(mod(pin.x,${SIDE}.),floor(pin.x/${SIDE}.)); gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.); gl_PointSize=uPin*uRes.y*pin.y; }`;
const FRAG = `precision highp float; uniform float uLamps; uniform sampler2D uLabels; varying vec4 vC; varying vec2 vCell;
void main(){
  float d=length(gl_PointCoord*2.-1.); if(d>1.) discard;
  float edge=smoothstep(1.,.92,d), fill=smoothstep(.87,.8,d), text=smoothstep(.2,.65,texture2D(uLabels,(vCell+gl_PointCoord)/${SIDE}.).r);
  float light=dot(vC.rgb,vec3(.2126,.7152,.0722)); bool pale=light>.3; vec3 ink=pale?vec3(0.):vec3(1.05), body=pale?min(vC.rgb*1.25,vec3(1.)):vC.rgb;
  vec3 c=mix(vec3(1.,.99,.96),mix(body,ink,text),fill);
  gl_FragColor=vec4(c*(1.+uLamps*.5),edge*vC.a);
}`;

export class Pins {
  readonly points: THREE.Points; private n = 0; private cells = new Map<string, number>(); private ink: CanvasRenderingContext2D; private labels: THREE.CanvasTexture;
  private at: THREE.BufferAttribute; private col: THREE.BufferAttribute; private pin: THREE.BufferAttribute;
  constructor(private max = 3000) {
    const g = new THREE.BufferGeometry(), add = (k: string, n: number) => { const a = new THREE.BufferAttribute(new Float32Array(max * n), n); a.setUsage(THREE.DynamicDrawUsage); g.setAttribute(k, a); return a; };
    this.at = add('position', 3); this.col = add('col', 4); this.pin = add('pin', 2);
    const canvas = document.createElement('canvas'); canvas.width = canvas.height = SIDE * CELL; this.ink = canvas.getContext('2d')!;
    this.ink.fillRect(0, 0, canvas.width, canvas.height); this.ink.fillStyle = '#fff'; this.ink.textAlign = 'center'; this.ink.textBaseline = 'middle';
    this.labels = new THREE.CanvasTexture(canvas); this.labels.flipY = false;
    this.points = new THREE.Points(g, new THREE.ShaderMaterial({ transparent: true, depthWrite: false, depthTest: false, uniforms: { ...U, uPin: { value: 0 }, uLabels: { value: this.labels } }, vertexShader: VERT, fragmentShader: FRAG }));
    this.points.frustumCulled = false; this.points.renderOrder = 45;
  }
  get count() { return this.n; }
  /** The place of a line number in the texture. Cell 0 stays empty, for a label that finds no room. */
  private cell(label: string) {
    let k = this.cells.get(label); if (k != null) return k;
    k = label && this.cells.size < SIDE * SIDE - 1 ? this.cells.size + 1 : 0; if (!k) return 0;
    const px = label.length < 2 ? 38 : label.length < 3 ? 34 : label.length < 4 ? 26 : 20;
    this.ink.font = `700 ${px}px Inter, system-ui, sans-serif`; this.ink.fillText(label, ((k % SIDE) + 0.5) * CELL, (Math.floor(k / SIDE) + 0.53) * CELL, CELL * 0.74);
    this.labels.needsUpdate = true; this.cells.set(label, k); return k;
  }
  begin() { this.n = 0; }
  add(x: number, y: number, z: number, c: THREE.Color, alpha: number, label: string, big: boolean) {
    if (this.n >= this.max) return; const i = this.n++;
    this.at.setXYZ(i, x, y, z); this.col.setXYZW(i, c.r, c.g, c.b, alpha); this.pin.setXY(i, this.cell(label), big ? 1.45 : 1);
  }
  /** height: of the canvas on the page, so that a pin has the same size on every screen */
  flush(height: number) {
    (this.points.material as THREE.ShaderMaterial).uniforms.uPin.value = SIZE / Math.max(1, height);
    for (const a of [this.at, this.col, this.pin]) { a.clearUpdateRanges(); a.addUpdateRange(0, this.n * a.itemSize); a.needsUpdate = this.n > 0; }
    this.points.geometry.setDrawRange(0, this.n); this.points.visible = this.n > 0;
  }
}
