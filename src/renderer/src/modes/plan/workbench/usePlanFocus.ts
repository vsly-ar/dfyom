// The 3D view framing the selected plan operation (v0.7 PW5, proposal § What the centre shows:
// "the camera framing it", `Viewport.focus`): once per selection, as soon as its toolpath is
// drawn, from the current view direction; not when the selection came from a click on its
// toolpath in the view (the user is looking at it). The deviation panel's chosen region
// (usePlanDeviationScene.ts) is framed instead when it is the newer request.
// Doc: docs/plans/proposal-plan-workbench.md#implementation-pw5
import { useState } from 'react'
import { useUi } from '../../../shell/ShellContext'
import type { Box, RunScene } from '../../../viewport'
import { usePlanState } from '../plan-store'
import { useCanvasView } from './PlanWorkbench'
import { toolpathBox } from './workbench-model'

type Focus = { readonly box: Box; readonly seq: number }

export function usePlanFocus(
  run: RunScene | null,
  deviation: Focus | undefined,
): Focus | undefined {
  const selected = useUi((s) => s.selection.plan)
  const viewPick = usePlanState((s) => s.viewPick)
  // PW10: the split halves the 3D view, its end widens it again: framed again then
  const split = useCanvasView()[0] === 'split'
  const key = selected === null ? null : `${selected}|${split ? 'split' : ''}`
  const focused = run?.focused
  const box =
    run?.lines == null || focused === undefined
      ? undefined
      : toolpathBox(run.lines, focused, run.frame)
  // the selection framed (or skipped) last, and the request made for it
  const [shown, setShown] = useState<{ id: string | null; focus: Focus | undefined }>({
    id: null,
    focus: undefined,
  })
  if (key !== shown.id && (selected === null || box !== undefined || selected === viewPick))
    setShown({
      id: key,
      focus:
        selected === null || selected === viewPick || box === undefined
          ? undefined
          : { box, seq: (shown.focus?.seq ?? 0) + 1 },
    })
  // the newer of the two requests wins (a region chosen selects its operation in the same step:
  // the region then wins)
  const [last, setLast] = useState<{ deviation: Focus | undefined; own: Focus | undefined }>({
    deviation,
    own: shown.focus,
  })
  const [winner, setWinner] = useState<'deviation' | 'own'>('own')
  if (last.deviation !== deviation || last.own !== shown.focus) {
    const next =
      deviation !== undefined && last.deviation !== deviation
        ? 'deviation'
        : shown.focus !== undefined && last.own !== shown.focus
          ? 'own'
          : winner
    setLast({ deviation, own: shown.focus })
    if (next !== winner) setWinner(next)
  }
  return winner === 'deviation' ? (deviation ?? shown.focus) : (shown.focus ?? deviation)
}
