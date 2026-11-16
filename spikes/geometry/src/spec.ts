// The spike part. Units: mm. Stock top at Z=0, bottom at Z=-20; XY origin at the stock corner.

export const SPEC = {
  stock: { x: 100, y: 60, z: 20 },
  facing: { depth: 0.5 },
  pocket: { cx: 50, cy: 30, w: 40, h: 25, cornerR: 4, depth: 8, floorFilletR: 2 },
  drill: { dia: 6, depth: 12, pointAngleDeg: 118, pattern: { cx: 50, cy: 30, w: 80, h: 40 } },
  chamfer: { size: 1 },
  profile: { cx: 50, cy: 30, w: 90, h: 50, cornerR: 5, toolDia: 6, tabs: { count: 4, width: 8, height: 3 } },
  /** Removal solids overshoot stock faces by this much to avoid coplanar boolean faces. */
  air: 1,
} as const;

/** Top of material after facing; pocket/drill/chamfer depths are measured from here. */
export const FACED_TOP = -SPEC.facing.depth;

export function drillTipLength(): number {
  const r = SPEC.drill.dia / 2;
  return r / Math.tan(((SPEC.drill.pointAngleDeg / 2) * Math.PI) / 180);
}

export function drillPositions(): [number, number][] {
  const { cx, cy, w, h } = SPEC.drill.pattern;
  return [
    [cx - w / 2, cy - h / 2],
    [cx + w / 2, cy - h / 2],
    [cx + w / 2, cy + h / 2],
    [cx - w / 2, cy + h / 2],
  ];
}
