// EB4 Edges selection filter in the design scene (proposal-edge-finishes.md § Entry points,
// "Select edges first"): while it is on (ui-store `edgeSelection`), the viewport draws every
// pickable loop (`selectCandidates`, EB3's loops and snap) and a click selects edges: a plain
// click one alone, Shift (Cmd, Ctrl) adds or removes, a click on nothing clears. Escape clears the
// edges, then ends the filter. Nothing goes into the document until the inspector's Chamfer or
// Add to. Doc: docs/conventions/ui.md#select-edges-eb4
import { useMemo } from 'react'
import type { StepEdges } from '../../../../core/geometry/step-edges'
import { useRegion2d, useUi } from '../../shell/ShellContext'
import { chamferMessages } from '../../messages/chamfer'
import type { LoopPickView } from '../../viewport'
import {
  clickedSelection,
  pickLoopOf,
  selectCandidates,
  selectedEdges,
  type SelectCandidate,
  type SelectedEdge,
} from './edge-pick'
import type { DesignPart } from './model'

const t = chamferMessages.edgeBreak

/** The selected edges as the inspector shows them. */
export interface EdgeSelectionView {
  readonly edges: readonly SelectedEdge[]
  /** Every selected loop, Clones copies included (the header's count). */
  readonly loops: number
}

/** The candidates and the selection of the Edges filter; undefined while it is off. */
export function useEdgeSelection(
  part: DesignPart | undefined,
  /** RE5: the part's edges (`useFilterEdges`); undefined until they are read. */
  edges: StepEdges | undefined,
): (EdgeSelectionView & { readonly candidates: readonly SelectCandidate[] }) | undefined {
  const selection = useUi((s) => s.edgeSelection)
  const port = useRegion2d()
  return useMemo(() => {
    if (part === undefined || selection === null) return undefined
    const candidates =
      edges === undefined ? [] : selectCandidates(part, selection.keys, port, edges)
    return {
      candidates,
      edges: selectedEdges(candidates, selection.keys),
      loops: candidates.filter((c) => c.state === 'picked').length,
    }
  }, [part, selection, port, edges])
}

export interface EdgeSelectScene {
  readonly loops: LoopPickView
  readonly banner: string
  readonly summary: string
  /** Escape: clears the selected edges, else ends the filter. */
  escape(): void
}

/** The viewport's side of the Edges filter: its loops, clicks, banner and summary. */
export function useEdgeSelect(
  part: DesignPart | undefined,
  edges: StepEdges | undefined,
): EdgeSelectScene | undefined {
  const selection = useUi((s) => s.edgeSelection)
  const selectEdges = useUi((s) => s.selectEdges)
  const setEdgeFilter = useUi((s) => s.setEdgeFilter)
  const view = useEdgeSelection(part, edges)
  return useMemo(() => {
    if (view === undefined || selection === null) return undefined
    const canonOf = new Map(view.candidates.map((c) => [c.key, c.canon]))
    // keys no loop has any more are dropped by the next click
    const live = view.edges.map((e) => e.edge.key)
    return {
      loops: {
        loops: view.candidates.map(pickLoopOf),
        onToggle: (key, extend) => selectEdges(clickedSelection(live, canonOf.get(key), extend)),
        onMiss: (extend) => selectEdges(clickedSelection(live, undefined, extend)),
      },
      banner: [
        view.loops === 0 ? t.selectPrompt : t.selected(view.loops),
        t.selectExtend,
        ...(view.candidates.some((c) => c.narrow === true) ? [t.pickSide] : []),
        view.loops === 0 ? t.selectEnd : t.selectClear,
      ].join(' · '),
      summary: t.selectSummary(
        view.candidates.filter((c) => c.state === 'free' || c.state === 'picked').length,
        view.loops,
      ),
      escape: () => (live.length > 0 ? selectEdges([]) : setEdgeFilter(false)),
    }
  }, [view, selection, selectEdges, setEdgeFilter])
}
