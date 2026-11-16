// Analytic volume of the spike part, independent of the mesh code.
import { drillTipLength, SPEC } from './spec.ts';

const rrArea = (w: number, h: number, r: number) => w * h - (4 - Math.PI) * r * r;
const rrPerimeter = (w: number, h: number, r: number) => 2 * (w + h) - 8 * r + 2 * Math.PI * r;

/** Area of the stock corner the profile tool never reaches (Simpson quadrature). */
function cornerLeftover(sx: number, sy: number, R: number): number {
  const N = 20000;
  const f = (u: number) => Math.min(sy, u < R ? Math.sqrt(R * R - u * u) : 0);
  let s = f(0) + f(sx);
  for (let i = 1; i < N; i++) s += f((i * sx) / N) * (i % 2 ? 4 : 2);
  return sx * sy - (s * sx) / (3 * N);
}

export function analyticVolumes() {
  const S = SPEC.stock;
  const stock = S.x * S.y * S.z;
  const facing = S.x * S.y * SPEC.facing.depth;
  const remainingZ = S.z - SPEC.facing.depth;

  const P = SPEC.pocket;
  const r = P.floorFilletR;
  const pocketPrism = rrArea(P.w, P.h, P.cornerR) * P.depth;
  // Pappus: fillet spandrel area x path length of its centroid.
  const spandrel = r * r * (1 - Math.PI / 4);
  const delta = (r * (10 - 3 * Math.PI)) / (12 - 3 * Math.PI);
  const filletRetained = spandrel * rrPerimeter(P.w - 2 * delta, P.h - 2 * delta, P.cornerR - delta);
  const pocket = pocketPrism - filletRetained;

  const c = SPEC.chamfer.size;
  const chamfer = 0.5 * c * c * rrPerimeter(P.w + (2 * c) / 3, P.h + (2 * c) / 3, P.cornerR + c / 3);

  const R = SPEC.drill.dia / 2;
  const drills = 4 * (Math.PI * R * R * SPEC.drill.depth + (Math.PI * R * R * drillTipLength()) / 3);

  const Q = SPEC.profile;
  const D = Q.toolDia;
  const sx = (S.x - Q.w) / 2 + Q.cornerR;
  const sy = (S.y - Q.h) / 2 + Q.cornerR;
  const leftover = 4 * cornerLeftover(sx, sy, Q.cornerR + D);
  const bandInStock = S.x * S.y - rrArea(Q.w, Q.h, Q.cornerR) - leftover;
  const tabs = Q.tabs.count * Q.tabs.width * Math.min(D, (S.x - Q.w) / 2) * Q.tabs.height;
  const profile = bandInStock * remainingZ - tabs;

  const part = stock - facing - pocket - chamfer - drills - profile;
  return { stock, facing, pocket, filletRetained, chamfer, drills, profile, tabs, part };
}
