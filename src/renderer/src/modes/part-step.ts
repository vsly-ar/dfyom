// The part at a step in the 3D views of Plan (hardening DF1125) and Design (DF1126): the switch's
// choice, and the picture of the operations cut, from main (`evaluation.partAtStep`). The last
// picture stays until the new one is there. Asked for once the subject's own evaluation has
// settled, and again after each edit, so a request an edit aborted is never repeated in vain.
// Doc: docs/plans/proposal-part-at-step.md, docs/architecture/workers.md#parts-at-a-step
import { useEffect, useRef, useState } from 'react'
import type { StepEdges } from '../../../core/geometry/step-edges'
import type { PartStepAsker } from '../../../shared/preload-api'
import type { PartEvaluationEntry } from '../state/evaluations'
import { useShell } from '../shell/ShellContext'
import { useInspectorMemory, useRememberedTab } from '../ui'
import type { PartStepView, ViewportMesh } from '../viewport'

/** The finished part, or the part at the selected step. */
export type PartView = 'finished' | 'inProcess'

/** At first (PS-D): Plan follows the selection; in Design later features are edited there too. */
const PART_VIEW_START: Readonly<Record<'design' | 'plan', PartView>> = {
  design: 'finished',
  plan: 'inProcess',
}

/** The mode's switch, remembered for the window (`inspectorTabs`). */
export function usePartView(mode: 'design' | 'plan'): [PartView, (v: PartView) => void] {
  const memory = useInspectorMemory()
  const key = `${mode}.3d.part`
  const stored = useRememberedTab(key)
  const view = stored === 'finished' || stored === 'inProcess' ? stored : PART_VIEW_START[mode]
  return [view, (v) => memory.setTab(key, v)]
}

/** What to draw: the operations cut, and the steps to make ready when idle. */
export interface StepRequest {
  readonly operationIds: readonly string[]
  readonly warmUp: readonly (readonly string[])[]
  /**
   * The plan's row whose step it is, the operations it cuts in tiles (another tile is another
   * step), and what else its cut depends on: it is asked for again when that changes (DF1401).
   */
  readonly at?: { readonly id: string; readonly tiles: string; readonly cut: string }
  /** Its edges too, for picking them (RE5). */
  readonly edges?: boolean
}

export interface StepPicture {
  /** The last picture made; absent: none yet (the finished part is drawn). */
  readonly drawn?: { readonly mesh: ViewportMesh; readonly partStep: PartStepView }
  /** The edges of what is drawn, when the step asks for them. */
  readonly edges?: StepEdges
  /** Of the step asked for: still being made, or it could not be. */
  readonly state: 'done' | 'pending' | 'failed'
  /** What is drawn was made before the last edit. */
  readonly outdated: boolean
}

/** Meshes kept to be drawn again: a few steps back and forth. */
const KEPT_MESHES = 8

const sameNumbers = (a: ArrayLike<number>, b: ArrayLike<number>): boolean => {
  if (a.length !== b.length) return false
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false
  return true
}

/**
 * The mesh of `kept` (the last drawn first) equal to `mesh`, else `mesh`, now the first (DF1501).
 * Every answer from main is a copy; the render buffers and edges are kept with the mesh object, so
 * a step drawn before is drawn again without making them. Compared by content, so main decides
 * what a step looks like, always.
 */
export function keptMesh(kept: ViewportMesh[], mesh: ViewportMesh): ViewportMesh {
  const at = kept.findIndex(
    (k) =>
      sameNumbers(k.positions, mesh.positions) &&
      sameNumbers(k.indices, mesh.indices) &&
      sameNumbers(k.triangleSurface, mesh.triangleSurface) &&
      k.surfaces.length === mesh.surfaces.length &&
      k.surfaces.every((s, i) => s === mesh.surfaces[i]),
  )
  const found = at < 0 ? mesh : kept.splice(at, 1)[0]!
  kept.unshift(found)
  kept.length = Math.min(kept.length, KEPT_MESHES)
  return found
}

interface Answer {
  readonly subject: string
  /** The request it answers. */
  readonly key: string
  readonly failed: boolean
  readonly drawn?: StepPicture['drawn']
  readonly edges?: StepEdges
  /** The evaluation input `drawn` was made from. */
  readonly drawnOf?: string
}

/** The picture of `step`; undefined without one (the finished part). */
export function useStepPicture(
  kind: 'part' | 'plan',
  id: string | undefined,
  evaluation: PartEvaluationEntry | undefined,
  step: StepRequest | undefined,
  /** Nobody looks (another mode): nothing is asked for and the last picture is kept. */
  paused = false,
  asker?: PartStepAsker,
): StepPicture | undefined {
  const { bridge } = useShell()
  const [answer, setAnswer] = useState<Answer | undefined>(undefined)
  const meshes = useRef<ViewportMesh[]>([])
  const subject = id === undefined ? undefined : `${kind}:${id}`
  const ids = step === undefined ? undefined : JSON.stringify(step.operationIds)
  const warmUp = step === undefined ? '[]' : JSON.stringify(step.warmUp)
  // a design whose evaluation failed still has the steps before the operation that fails
  const settled =
    evaluation?.status === 'done' || (kind === 'part' && evaluation?.status === 'failed')
  const input = evaluation?.inputHash ?? ''
  const edges = step?.edges === true
  const at = step?.at?.id
  const tiles = step?.at?.tiles ?? ''
  const cut = step?.at?.cut ?? ''
  const key = `${input}|${ids ?? ''}${edges ? '|edges' : ''}|${tiles}|${cut}`
  useEffect(() => {
    if (paused) return
    if (id === undefined || subject === undefined || ids === undefined) {
      setAnswer(undefined)
      return
    }
    if (!settled) return
    let live = true
    const operationIds = JSON.parse(ids) as string[]
    void bridge.evaluation
      .partAtStep({
        subject: { kind, id },
        operationIds,
        warmUp: JSON.parse(warmUp) as string[][],
        ...(at === undefined ? {} : { at }),
        ...(edges ? { edges } : {}),
        ...(asker === undefined ? {} : { asker }),
      })
      .then((r) => {
        // aborted: the subject was edited; its next settled evaluation asks again
        if (!live || r === null || (!r.ok && r.error.code === 'op.aborted')) return
        const mesh = r.ok ? keptMesh(meshes.current, r.mesh) : undefined
        setAnswer((all) => {
          const last = all?.subject === subject ? all : undefined
          if (mesh !== undefined && r.ok) {
            // the same picture again (only the warm-up is another): the mesh drawn stays
            if (last?.key === key && !last.failed) return all
            const partStep = { key: `${ids}${tiles}`, operations: operationIds.length }
            return {
              subject,
              key,
              failed: false,
              drawn: { mesh, partStep },
              ...(r.edges === undefined ? {} : { edges: r.edges }),
              drawnOf: input,
            }
          }
          return {
            subject,
            key,
            failed: true,
            ...(last?.drawn === undefined ? {} : { drawn: last.drawn }),
            ...(last?.edges === undefined ? {} : { edges: last.edges }),
            ...(last?.drawnOf === undefined ? {} : { drawnOf: last.drawnOf }),
          }
        })
      })
    return () => {
      live = false
    }
  }, [bridge, kind, id, subject, ids, warmUp, at, tiles, edges, settled, input, key, paused, asker])
  if (step === undefined || paused) return undefined
  const mine = answer?.subject === subject ? answer : undefined
  return {
    ...(mine?.drawn === undefined ? {} : { drawn: mine.drawn }),
    ...(mine?.edges === undefined ? {} : { edges: mine.edges }),
    state: mine?.key !== key ? 'pending' : mine.failed ? 'failed' : 'done',
    outdated: mine?.drawn !== undefined && mine.drawnOf !== input,
  }
}
