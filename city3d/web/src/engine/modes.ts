/** Display modes. A mode is plain data: what the last image pass does and what the page wears around it. */
export type ModeId = 'default' | 'wireframe';
export interface EdgeLook {
  /** line and backdrop colours, as shown on screen (0..1) */
  line: [number, number, number]; back: [number, number, number];
  /** how much of the lit scene still shows through the lines */
  keep: number;
}
export interface RenderMode {
  id: ModeId;
  /** draw surface edges from the depth buffer in place of the shaded image */
  edges: EdgeLook | null;
  /** scanlines over the page */
  overlay: boolean;
  /** fixed-width type in the details panel */
  mono: boolean;
}
export const MODES: Record<ModeId, RenderMode> = {
  default: { id: 'default', edges: null, overlay: false, mono: false },
  wireframe: { id: 'wireframe', edges: { line: [0.2, 1, 0.42], back: [0, 0.016, 0.006], keep: 0.22 }, overlay: true, mono: true },
};
/** Seconds to fade a mode in and out. */
export const MODE_FADE = { in: 0.7, out: 0.45 };
