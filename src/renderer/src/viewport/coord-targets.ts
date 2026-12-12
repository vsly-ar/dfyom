// Hardening DF637 (UX audit 2026-12-12 H5): the run scene's surfaces the coordinate and measure
// tools pick (`snap-pick.ts` raycasts the meshes tagged `userData.measure`). A simulated stock is
// drawn instead of the part (SM4) by a vertex shader, so it has no triangles where it is seen, and
// the bed and the travel are lines and rings: in Run on the simulated machine nothing was under the
// pointer and the tool showed no reading and placed no pin. These are invisible stand-ins in the
// run layer's frame (work coordinates): the simulated stock's box (its uncut top; a cut floor reads
// at the box's top until the column map is picked itself) and the bed, the spoilboard top over the
// travel's X Y (the travel's floor without a bed). Doc: docs/conventions/ui.md#coordinates-df616df619
import { BoxGeometry, Mesh, MeshBasicMaterial } from 'three'
import type { RunScene } from './RunLayer'
import type { Box } from './mesh'

/** A stand-in surface: what it is (`userData.measure`) and its box in the run layer's frame. */
export interface CoordTarget {
  readonly kind: 'simStock' | 'bed'
  readonly box: Box
}

/** The run scene's stand-ins: the simulated stock's box, then the bed over the travel. Pure. */
export function runCoordTargets(run: {
  readonly simBox?: Box | undefined
  readonly envelope?: RunScene['envelope']
  /** The spoilboard top's Z (`RunScene.bed`); absent: the travel's floor. */
  readonly bedZ?: number | undefined
}): CoordTarget[] {
  const out: CoordTarget[] = []
  if (run.simBox !== undefined) out.push({ kind: 'simStock', box: run.simBox })
  const env = run.envelope
  if (env !== undefined) {
    const z = run.bedZ ?? env.min[2]
    out.push({
      kind: 'bed',
      box: { min: [env.min[0], env.min[1], z], max: [env.max[0], env.max[1], z] },
    })
  }
  return out
}

const hidden = new MeshBasicMaterial({ visible: false })
const noRaycast = (): void => {}

/**
 * A stand-in as a three.js mesh: never drawn (an invisible material), not an R3F event target
 * (`raycast` off: the snap picker calls `Mesh.prototype.raycast` itself), tagged for the picker.
 * The caller disposes its geometry.
 */
export function coordTargetMesh(t: CoordTarget): Mesh {
  const { min, max } = t.box
  const g = new BoxGeometry(max[0] - min[0], max[1] - min[1], max[2] - min[2])
  const m = new Mesh(g, hidden)
  m.position.set((min[0] + max[0]) / 2, (min[1] + max[1]) / 2, (min[2] + max[2]) / 2)
  m.userData['measure'] = t.kind
  m.raycast = noRaycast
  return m
}
