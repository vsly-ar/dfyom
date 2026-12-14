/**
 * A circle as quarter arcs, for every host that writes one into an outline (a split joint's
 * T-bones, corner reliefs): an arc of half a turn or more is ill-posed where only its ends and
 * radius are kept (a shape's path, CavalierContours' bulges).
 */
import type { Vec2 } from '../model'

/** The four points a circle's quarter arcs start at, counter-clockwise from its +x point. */
export const quarterPoints = (centre: Vec2, r: number): readonly [Vec2, Vec2, Vec2, Vec2] => {
  const at = (k: number): Vec2 => [
    centre[0] + r * Math.cos((k * Math.PI) / 2),
    centre[1] + r * Math.sin((k * Math.PI) / 2),
  ]
  return [at(0), at(1), at(2), at(3)]
}

/**
 * A T-bone's centre: on the wall leaving `corner` in unit direction `along`, one radius from the
 * corner, so the circle passes through it and the notch lies wholly in that wall.
 * Doc: docs/modes/corner-reliefs.md#geometry, docs/modes/split-parts.md#implementation-4d
 */
export const tBoneCentre = (corner: Vec2, along: Vec2, r: number): Vec2 => [
  corner[0] + along[0] * r,
  corner[1] + along[1] * r,
]
