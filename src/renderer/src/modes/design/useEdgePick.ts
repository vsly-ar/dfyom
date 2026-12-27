// EB3 Pick edges in the design scene (proposal-edge-finishes.md § Pick edges mode): while the
// edge break inspector's Pick edges is on (ui-store `pick.edgeBreak`), the viewport's loops with
// their states and chips (`edge-pick.ts`) and the toggle: each click one `design.edgeBreak.update`
// (one undo step). The pick ends when the edge break is no longer selected or no longer exists.
// Doc: docs/conventions/ui.md#pick-edges-eb3
import { useEffect, useMemo, useRef } from 'react'
import type { StepEdges } from '../../../../core/geometry/step-edges'
import { useRegion2d, useUi } from '../../shell/ShellContext'
import { chamferMessages } from '../../messages/chamfer'
import type { LoopPickView } from '../../viewport'
import { pickBanner, pickCandidates, pickLoopOf, toggleArgs } from './edge-pick'
import { isEdgeBreak } from './edge-break-view'
import type { DesignPart } from './model'
import { useCommand } from './useDesign'

export interface EdgePickScene {
  readonly loops: LoopPickView
  readonly banner: string
  /** The viewport summary's line for screen readers. */
  readonly summary: string
}

export function useEdgePick(
  part: DesignPart | undefined,
  selected: string | null,
  /** RE5: the part's edges before the edge break; undefined until they are read. */
  edges: StepEdges | undefined,
  /** UXD-07: those after it, at the end of the design. */
  later: StepEdges | undefined,
): EdgePickScene | undefined {
  const pick = useUi((s) => s.pick)
  const setPick = useUi((s) => s.setPick)
  const port = useRegion2d()
  const call = useCommand()
  const id = pick?.edgeBreak
  const feature = id === undefined ? undefined : part?.dto.features?.find((f) => f.id === id)
  // a new edge break (Add › Chamfer) may start picking before the document shows it: only one
  // seen and then gone (removed, undone) ends the pick
  const seen = useRef<string | undefined>(undefined)
  const exists = isEdgeBreak(feature)
  useEffect(() => {
    if (id === undefined) return
    if (exists) seen.current = id
    if (selected !== id || (!exists && seen.current === id)) setPick(null)
  }, [id, exists, selected, setPick])

  return useMemo(() => {
    if (part === undefined || feature === undefined || !isEdgeBreak(feature)) return undefined
    // no edge is offered before it is known where it is
    const candidates = edges === undefined ? [] : pickCandidates(part, feature, port, edges, later)
    const byKey = new Map(candidates.map((c) => [c.key, c]))
    return {
      loops: {
        loops: candidates.map(pickLoopOf),
        onToggle: (key: string) => {
          const c = byKey.get(key)
          if (c === undefined) return
          void call('design.edgeBreak.update', {
            partId: part.dto.id,
            featureId: feature.id,
            ...toggleArgs(feature, c),
          })
        },
      },
      banner: pickBanner(
        feature,
        candidates.some((c) => c.narrow === true && c.state !== 'dimmed'),
      ),
      summary: chamferMessages.edgeBreak.pickSummary(
        // EB3d: a cut loop's single sides count as its loop until picked
        candidates.filter((c) => c.state === 'free' && c.narrow !== true).length,
        candidates.filter((c) => c.state === 'picked').length,
      ),
    }
  }, [part, feature, port, edges, later, call])
}
