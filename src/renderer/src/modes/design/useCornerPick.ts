// Picking the corners that take a relief in the 3D view: while the Corners group's Pick corners is
// on (ui-store `pick.cornersOf`), a marker at every sharp inside corner and, for a T-bone, at its
// other wall. Each click is one update of the operation (one undo step). Ends with Escape, Done,
// another selection, or when the operation has no reliefs any more.
// Doc: docs/modes/corner-reliefs.md#ui, docs/conventions/ui.md#pick-edges-eb3
import { useEffect, useMemo } from 'react'
import { cornerReliefMessages as t } from '../../messages/corner-reliefs'
import { useRegion2d, useUi } from '../../shell/ShellContext'
import type { LoopPickView } from '../../viewport'
import { cornerMarkers, cornerRows, movedWalls, toggledCorners } from './corner-view'
import type { DesignPart } from './model'
import { useCommand } from './useDesign'

/** No surface of the part is picked. */
export const NO_SURFACES: ReadonlySet<string> = new Set()

export interface CornerPickScene {
  readonly loops: LoopPickView
  readonly banner: string
  /** The viewport summary's line for screen readers. */
  readonly summary: string
}

export function useCornerPick(
  part: DesignPart | undefined,
  selected: string | null,
): CornerPickScene | undefined {
  const id = useUi((s) => s.pick?.cornersOf)
  const setPick = useUi((s) => s.setPick)
  const port = useRegion2d()
  const call = useCommand()
  const op = id === undefined ? undefined : part?.dto.operations.find((o) => o.id === id)
  const reliefs = op?.kind === 'pocket' || op?.kind === 'profile' ? op.reliefs : undefined
  const over = id !== undefined && (selected !== id || reliefs === undefined)
  useEffect(() => {
    if (over) setPick(null)
  }, [over, setPick])

  return useMemo(() => {
    if (part === undefined || op === undefined || reliefs === undefined) return undefined
    const markers = cornerMarkers(part, op, port)
    const rows = cornerRows(part, op, port)
    const update = (args: Record<string, unknown>) =>
      void call(`design.${op.kind}.update`, {
        partId: part.dto.id,
        operationId: op.id,
        reliefs: args,
      })
    return {
      loops: {
        loops: markers.map((m) => ({
          key: m.key,
          points: m.points,
          open: false,
          label: m.label,
          state: m.picked ? ('picked' as const) : ('free' as const),
        })),
        onToggle: (key: string) => {
          const m = markers.find((x) => x.key === key)
          if (m === undefined) return
          update(
            m.wall === undefined
              ? { corners: toggledCorners(rows, m.index) }
              : { cornerWalls: movedWalls(reliefs, m.index, m.wall) },
          )
        },
      },
      banner: t.pickBanner(op.name, reliefs.kind === 'tbone'),
      summary: t.pickSummary(rows.length, rows.filter((r) => r.relieved).length),
    }
  }, [part, op, reliefs, port, call])
}
