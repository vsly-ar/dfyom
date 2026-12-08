/**
 * The entry geometry the pocket generators and the (i) sketches share (v0.7 PW16, the learning
 * layer: "a sketch calls the same core function that makes the toolpath",
 * docs/conventions/info-tips.md#view-kinds): how far a ramp runs to descend, how far a helix
 * descends per turn and in how many whole turns it reaches a level.
 * Doc: docs/plans/proposal-plan-workbench.md#implementation-pw16
 */

/** The horizontal run (mm) a ramp at `angle`° needs to descend `drop` mm (drop ÷ tan angle). */
export function rampRun(drop: number, angle: number): number {
  const tan = Math.tan((angle * Math.PI) / 180)
  return tan > 0 ? drop / tan : Infinity
}

/** How far (mm) one turn of a helix of `radius` at `angle`° descends: 2πr · tan angle. */
export function helixTurnDrop(radius: number, angle: number): number {
  return 2 * Math.PI * radius * Math.tan((angle * Math.PI) / 180)
}

/**
 * The whole turns a helix of `radius` at a slope of `tan` (tan of its angle) takes to descend
 * `drop` mm: at least one, each no steeper than the angle (the generators' rule).
 */
export function helixTurns(drop: number, radius: number, tan: number): number {
  return Math.max(1, Math.ceil(drop / (2 * Math.PI * radius * tan) - 1e-9))
}
