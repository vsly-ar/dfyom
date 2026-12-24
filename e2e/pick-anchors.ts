// The 3D view's pick anchors (EdgePick3d's `data-pick-anchors`: each loop's point, dimmed ones' too, nearest
// the camera, canvas px), read only while the camera rests at its end pose (the Viewport's
// `data-camera-position` = `data-camera-position-end`, same target). The anchors follow the camera
// each frame, so one read mid-turn (a view key, the accessible "View: Bottom." already shown)
// puts the pointer where the loop no longer is once the turn ends (hardening DF926: on CI's
// SwiftShader the turn's frames came slower and a hover missed). The part turns on its own too, to
// the selected side (DF1200), while the camera rests: `data-pose-turning` on the canvas (DF1340).
// Doc: docs/conventions/testing.md#load-stable-tests
import type { Locator } from '@playwright/test'
import { expect } from './app.fixture'

export interface PickAnchor {
  readonly label: string
  readonly state: string
  readonly x: number
  readonly y: number
  readonly narrow?: boolean
}

/** The anchors, or null while the camera or the part turns; anchors and camera come from one frame. */
export async function restingAnchors(canvas: Locator): Promise<PickAnchor[] | null> {
  // runs in the renderer; this tsconfig has no DOM lib
  const read = await canvas.evaluate((el) => {
    type El = { dataset: Record<string, string | undefined>; closest(s: string): El | null }
    const c = el as unknown as El
    const view = c.closest('[data-camera-position-end]')?.dataset
    return {
      anchors: c.dataset['pickAnchors'],
      turning: c.dataset['poseTurning'] !== undefined,
      now: view === undefined ? undefined : `${view['cameraPosition']}|${view['cameraTarget']}`,
      end: view === undefined ? undefined : `${view['cameraPositionEnd']}|${view['cameraEnd']}`,
    }
  })
  if (read.turning || read.now === undefined || read.end === undefined) return null
  const nums = (s: string) => s.split(/[|,]/).map(Number)
  // `-end` carries the distance first: compare the end position and target with now's
  const [px, py, pz, tx, ty, tz] = nums(read.now)
  const end = nums(read.end)
  const want = [end[0], end[1], end[2], end[4], end[5], end[6]]
  const resting = [px, py, pz, tx, ty, tz].every((v, i) => Math.abs(v! - want[i]!) < 0.005)
  if (!resting) return null
  return read.anchors === undefined ? [] : (JSON.parse(read.anchors) as PickAnchor[])
}

/** The first anchor `match` takes while the camera rests (waits for both). */
export async function restingAnchor(
  canvas: Locator,
  match: (a: PickAnchor) => boolean,
  timeout?: number,
): Promise<PickAnchor> {
  let found: PickAnchor | undefined
  await expect
    .poll(
      async () => {
        found = (await restingAnchors(canvas))?.find(match)
        return found !== undefined
      },
      timeout === undefined ? {} : { timeout },
    )
    .toBe(true)
  return found!
}
