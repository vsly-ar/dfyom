// Cutting operations: each returns removal(op) − retained(op) as a Manifold.
// Pure functions: Manifold WASM instance injected; Clipper2 is pure TS.
import type { Manifold, Vec2 } from 'manifold-3d';
import { differenceD, EndType, FillRule, inflatePathsD, JoinType, type PathsD } from 'clipper2-ts';
import { arcSegments, circleSegments, roundedRect, type Contour, type V2 } from './contour.ts';
import { Arena, loft, relabel, SurfaceRegistry, type Wasm } from './mesh.ts';
import { drillPositions, drillTipLength, FACED_TOP, SPEC } from './spec.ts';

export type PocketMethod = 'loft' | 'stairs' | 'minkowski';

export interface Ctx {
  wasm: Wasm;
  reg: SurfaceRegistry;
  arena: Arena;
  /** Geometric tolerance (mm): arc chord sagitta and fillet approximation error. */
  tol: number;
  /** Diagnostics an op wants reported (e.g. slice count). */
  info: Record<string, number | string>;
}

const OVERLAP = 0.05; // mm; see stairs pocket
const CLIPPER_PRECISION = 8; // decimal places; clipper2-ts PathsD default is 2 (=0.01 mm grid!)

function toPathD(pts: V2[]): { x: number; y: number }[] {
  return pts.map(([x, y]) => ({ x, y }));
}
function toPolys(paths: PathsD): Vec2[][] {
  return paths.map((p) => p.map((q) => [q.x, q.y] as Vec2));
}
function clipperOffset(pts: V2[], delta: number, tol: number): PathsD {
  return inflatePathsD([toPathD(pts)], delta, JoinType.Round, EndType.Polygon, 2, CLIPPER_PRECISION, tol);
}

// ---------------------------------------------------------------- facing
export function facing(ctx: Ctx): Manifold {
  const { wasm, reg, arena } = ctx;
  const { x, y } = SPEC.stock;
  const a = SPEC.air;
  const h = SPEC.facing.depth + a;
  const top = reg.id('facing1.top');
  const air = reg.id('facing1.air');
  const box = arena.keep(wasm.Manifold.cube([x + 2 * a, y + 2 * a, h], true));
  const lab = arena.keep(relabel(wasm, reg, box, (_c, n) => (n[2] < -0.9 ? top : air)));
  return arena.keep(lab.translate([x / 2, y / 2, FACED_TOP + h / 2]));
}

// ---------------------------------------------------------------- pocket
/** Stair-step slice count so that the left-over material deviates <= tol from the fillet. */
export function stairCount(r: number, tol: number): number {
  for (let n = 1; n < 5000; n++) {
    let err = 0;
    for (let k = 0; k < n; k++) {
      const pk = (k * Math.PI) / 2 / n, pk1 = ((k + 1) * Math.PI) / 2 / n;
      err = Math.max(err, r - Math.hypot(r * Math.sin(pk), r * Math.cos(pk1)));
    }
    if (err <= tol) return n;
  }
  return 5000;
}

export function pocket(ctx: Ctx, method: PocketMethod): Manifold {
  const { wasm, reg, arena, tol } = ctx;
  const P = SPEC.pocket;
  const r = P.floorFilletR;
  const floor = FACED_TOP - P.depth;
  const height = FACED_TOP + SPEC.air - floor; // local z: floor at 0
  const outline = roundedRect(0, 0, P.w, P.h, P.cornerR, tol); // origin-centred (float32 mesh I/O)
  let local: Manifold;

  if (method === 'loft') {
    // Ruled bands between offset copies of the outline, one level per fillet angle step.
    const n = arcSegments(r, Math.PI / 2, tol);
    ctx.info['pocket.filletLevels'] = n;
    const levels = [];
    for (let k = 0; k <= n; k++) {
      const phi = (k * Math.PI) / 2 / n;
      levels.push({ offset: -r + r * Math.sin(phi), z: r - r * Math.cos(phi) });
    }
    levels.push({ offset: 0, z: height });
    const floorId = reg.id('pocket1.floor');
    const fillet = reg.id('pocket1.floorFillet');
    const air = reg.id('pocket1.air');
    const wall = (seg: number) => reg.id(seg % 2 === 0 ? `pocket1.wall[${seg / 2}]` : `pocket1.corner[${(seg - 1) / 2}]`);
    local = arena.keep(loft(wasm, reg, outline, levels, (k, seg) => (k < n ? fillet : wall(seg)), floorId, air));
  } else if (method === 'stairs') {
    // Stack of Clipper2-offset slabs; each slab uses the inset at its lower end (never cuts the fillet).
    const n = stairCount(r, tol);
    ctx.info['pocket.stairSlices'] = n;
    const parts: Manifold[] = [];
    for (let k = 0; k < n; k++) {
      const p0 = (k * Math.PI) / 2 / n, p1 = ((k + 1) * Math.PI) / 2 / n;
      const h0 = r - r * Math.cos(p0), h1 = r - r * Math.cos(p1);
      const inset = r - r * Math.sin(p0);
      const cs = arena.keep(new wasm.CrossSection(toPolys(clipperOffset(outline.pts, -inset, tol)), 'NonZero'));
      // Each slab pokes OVERLAP into the (wider) slab/prism above. Slabs that merely touch on a
      // coplanar face stay separate shells in Manifold (symbolic perturbation) and later leave a
      // zero-thickness membrane sealing the pocket. Contained overlap changes no geometry.
      parts.push(arena.keep(arena.keep(cs.extrude(h1 - h0 + OVERLAP)).translate([0, 0, h0])));
    }
    const top = arena.keep(new wasm.CrossSection([outline.pts as Vec2[]]));
    parts.push(arena.keep(arena.keep(top.extrude(height - r)).translate([0, 0, r])));
    local = arena.keep(reg.markCoarse(arena.keep(wasm.Manifold.union(parts)).asOriginal(), 'pocket1(stairs)'));
  } else {
    // Minkowski sum of the inset prism with a sphere of the fillet radius (exact for r <= corner radius).
    const inner = arena.keep(new wasm.CrossSection(toPolys(clipperOffset(outline.pts, -r, tol)), 'NonZero'));
    const prism = arena.keep(arena.keep(inner.extrude(height - 2 * r)).translate([0, 0, r]));
    const segs = circleSegments(r, tol);
    ctx.info['pocket.sphereSegments'] = segs;
    const sphere = arena.keep(wasm.Manifold.sphere(r, segs));
    local = arena.keep(reg.markCoarse(arena.keep(prism.minkowskiSum(sphere)).asOriginal(), 'pocket1(minkowski)'));
  }
  return arena.keep(local.translate([P.cx, P.cy, floor]));
}

// ---------------------------------------------------------------- drilling
export function drilling(ctx: Ctx): Manifold {
  const { wasm, reg, arena, tol } = ctx;
  const R = SPEC.drill.dia / 2;
  const tip = drillTipLength();
  const segs = circleSegments(R, tol);
  ctx.info['drill.segments'] = segs;
  // Profile in (radius, z) with hole top at z=0 (faced top), revolved about Z.
  const profile: Vec2[] = [[0, SPEC.air], [0, -SPEC.drill.depth - tip], [R, -SPEC.drill.depth], [R, SPEC.air]];
  const cs = arena.keep(new wasm.CrossSection([profile]));
  const holes = drillPositions().map(([x, y], i) => {
    const base = arena.keep(cs.revolve(segs));
    const wall = reg.id(`drill1.hole[${i}].wall`);
    const tipId = reg.id(`drill1.hole[${i}].tip`);
    const air = reg.id(`drill1.hole[${i}].air`);
    const lab = arena.keep(relabel(wasm, reg, base, (_c, n) => (n[2] > 0.5 ? air : n[2] < -0.05 ? tipId : wall)));
    return arena.keep(lab.translate([x, y, FACED_TOP]));
  });
  return arena.keep(wasm.Manifold.union(holes));
}

// ---------------------------------------------------------------- chamfer
export function chamfer(ctx: Ctx): Manifold {
  const { wasm, reg, arena, tol } = ctx;
  const P = SPEC.pocket;
  const c = SPEC.chamfer.size;
  const outline = roundedRect(0, 0, P.w, P.h, P.cornerR, tol);
  const face = reg.id('chamfer1.face');
  const air = reg.id('chamfer1.air');
  // The 45° face continues c below the edge into the pocket's removal: overlapping instead of
  // sharing the pocket-wall boundary avoids slivers when the pocket wall is discretized differently.
  const levels = [{ offset: -c, z: -2 * c }, { offset: c, z: 0 }, { offset: c, z: SPEC.air }];
  const local = arena.keep(loft(wasm, reg, outline, levels, (k) => (k === 0 ? face : air), air, air));
  return arena.keep(local.translate([P.cx, P.cy, FACED_TOP]));
}

// ---------------------------------------------------------------- profile with tabs
export function profile(ctx: Ctx): Manifold {
  const { wasm, reg, arena, tol } = ctx;
  const P = SPEC.profile;
  const S = SPEC.stock;
  const a = SPEC.air;
  const contour: Contour = roundedRect(0, 0, P.w, P.h, P.cornerR, tol);
  const outer = clipperOffset(contour.pts, P.toolDia, tol); // tool outside the part: band = contour .. contour+D
  const band = differenceD(outer, [toPathD(contour.pts)], FillRule.NonZero, CLIPPER_PRECISION);
  ctx.info['profile.bandVerts'] = band.reduce((s, p) => s + p.length, 0);
  const cs = arena.keep(new wasm.CrossSection(toPolys(band), 'NonZero'));
  const zLen = S.z + 2 * a; // through the stock: -20-a .. +a
  const raw = arena.keep(arena.keep(cs.extrude(zLen)).translate([0, 0, -zLen / 2]));
  const wallId = reg.id('profile1.wall');
  const outerId = reg.id('profile1.outerWall');
  const air = reg.id('profile1.air');
  const hx = P.w / 2 + 1e-3, hy = P.h / 2 + 1e-3;
  const removal = arena.keep(
    relabel(wasm, reg, raw, (c, n) =>
      Math.abs(n[2]) > 0.5 ? air : Math.abs(c[0]) <= hx && Math.abs(c[1]) <= hy ? wallId : outerId,
    ),
  );

  // Retained regions: tabs at the middle of each side, spanning the band, from the stock bottom up.
  const T = P.tabs;
  const across = P.toolDia + 2; // generous: only its intersection with the band matters
  const mids: { at: V2; alongX: boolean }[] = [
    { at: [0, -P.h / 2 - P.toolDia / 2], alongX: true },
    { at: [P.w / 2 + P.toolDia / 2, 0], alongX: false },
    { at: [0, P.h / 2 + P.toolDia / 2], alongX: true },
    { at: [-P.w / 2 - P.toolDia / 2, 0], alongX: false },
  ];
  const tabH = T.height + a; // from below the stock bottom to bottom + height
  const tabs = mids.map(({ at, alongX }, i) => {
    const box = arena.keep(wasm.Manifold.cube(alongX ? [T.width, across, tabH] : [across, T.width, tabH], true));
    const top = reg.id(`profile1.tab[${i}].top`);
    const side = reg.id(`profile1.tab[${i}].side`);
    const below = reg.id(`profile1.tab[${i}].air`);
    const lab = arena.keep(relabel(wasm, reg, box, (_c, n) => (n[2] > 0.9 ? top : n[2] < -0.9 ? below : side)));
    // local z of the band solid: stock spans -S.z/2 .. +S.z/2
    return arena.keep(lab.translate([at[0], at[1], -S.z / 2 - a + tabH / 2]));
  });
  const retained = arena.keep(wasm.Manifold.union(tabs));
  const net = arena.keep(removal.subtract(retained));
  return arena.keep(net.translate([P.cx, P.cy, -S.z / 2]));
}
