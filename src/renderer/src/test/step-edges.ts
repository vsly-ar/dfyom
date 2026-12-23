// The parts at a step behind the fake bridge, built by the real solid kernel (DF1122, RE5): the 3D
// view's pickers draw and pick the edges of the solid, so their tests need one. Loads the vendored
// wasm modules, as the worker does.
import type { Dispatcher } from '../../../core/commands/dispatcher'
import { partGeometryInput } from '../../../core/design/load'
import type { Region2dPort } from '../../../core/geometry/2d/port'
import { evaluatePart, evaluateStep } from '../../../core/geometry/evaluate'
import { loadManifold } from '../../../core/geometry/manifold'
import { stepInput } from '../../../core/geometry/part-at-step'
import { stepEdges, type StepEdges } from '../../../core/geometry/step-edges'
import type { ProjectDoc } from '../../../core/project/document'
import type { EvaluationMesh, PreloadApi } from '../../../shared/preload-api'

const kernel = loadManifold()

/** The part with only `operationIds` cut, and its edges. */
export async function partAtStep(
  doc: ProjectDoc,
  partId: string,
  operationIds: readonly string[],
  port: Region2dPort | undefined,
): Promise<{ mesh: EvaluationMesh; edges: StepEdges }> {
  const solids = (await kernel).expect('the solid kernel loads')
  const input = partGeometryInput(doc, partId, port).expect('the part has a geometry input')
  const { breaks } = solids
    .withSolids((s) => evaluatePart(input, s, undefined, port))
    .expect('the part evaluates')
  const step = solids
    .withSolids((s) =>
      evaluateStep(stepInput(input, operationIds, breaks, true), s, undefined, port),
    )
    .expect('the step evaluates')
  const { positions, indices, triangleSurface, surfaces, solidEdges } = step
  return {
    mesh: { positions, indices, triangleSurface, surfaces },
    edges: stepEdges(solidEdges!, input, operationIds, breaks),
  }
}

/** `evaluation.partAtStep` of a bridge bound to `d`. */
export const partAtStepOf =
  (d: Dispatcher, port?: Region2dPort): PreloadApi['evaluation']['partAtStep'] =>
  async ({ subject, operationIds, edges }) => {
    const step = await partAtStep(d.doc, subject.id, operationIds, port)
    return { ok: true, mesh: step.mesh, ...(edges === true ? { edges: step.edges } : {}) }
  }
