// The current toolpaths of the operations Run lists before a run and in "Resume at" (RL3, DF1160).
// Doc: docs/modes/run-layout.md
import { useEffect, useState } from 'react'
import type { Toolpath } from '../../../../core/toolpath/model'
import { useShell } from '../../shell/ShellContext'
import type { ResumePoint } from './plan-info'

type Toolpaths = ReadonlyMap<string, Toolpath>
const NONE: Toolpaths = new Map()

/**
 * By plan operation of `points`: its toolpath while it is current. Read for these points (another
 * plan or setup has none until its own arrive) and again when toolpaths are generated.
 */
export function usePointToolpaths(
  planId: string | undefined,
  points: readonly ResumePoint[],
): Toolpaths {
  const { bridge, replica: events } = useShell()
  const [read, setRead] = useState<{ readonly of: readonly unknown[]; readonly found: Toolpaths }>({
    of: [],
    found: NONE,
  })
  // toolpaths generated meanwhile (Plan mode, a run, another window)
  const [generated, setGenerated] = useState(0)
  useEffect(
    () =>
      events.onEvent((e) => {
        if (e.type === 'job' && e.name === 'plan.toolpath.generate' && e.state === 'finished')
          setGenerated((n) => n + 1)
      }),
    [events],
  )
  useEffect(() => {
    if (planId === undefined || points.length < 2) return
    let live = true
    const ids = [...new Set(points.map((p) => p.planOperationId))]
    void Promise.all(
      ids.map((planOperationId) => bridge.call('plan.toolpath.get', { planId, planOperationId })),
    ).then((replies) => {
      if (!live) return
      const found = new Map<string, Toolpath>()
      replies.forEach((r, i) => {
        if (!r.ok) return
        const v = r.value as { toolpath: Toolpath | null; stale: boolean }
        if (v.toolpath !== null && !v.stale) found.set(ids[i]!, v.toolpath)
      })
      setRead({ of: points, found })
    })
    return () => {
      live = false
    }
  }, [bridge, planId, points, generated])
  return read.of === points ? read.found : NONE
}
