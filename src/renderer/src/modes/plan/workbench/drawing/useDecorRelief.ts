// PW14b: the drawing's relief of a decorative pass (core `toolpath/decor-relief.ts`): its toolpath
// stamped on a fine grid and shaded, as an image laid under the toolpath in the plan view, so the
// pattern's look shows before simulating. PW15b: made off the main thread by the window's relief
// worker (`../../decor-relief-client.ts`, kept by the toolpath's moves and the tool) and drawn
// once it is there; none where nothing can encode the image (jsdom).
// Doc: docs/plans/proposal-plan-workbench.md#implementation-pw14b,
// docs/plans/proposal-plan-workbench.md#implementation-pw15b
import { useEffect, useMemo, useState } from 'react'
import type { Tool } from '../../../../../../core/library/tool'
import { toolpathTool } from '../../../../../../core/toolpath/inputs'
import type { Toolpath } from '../../../../../../core/toolpath/model'
import { reliefClient } from '../../decor-relief-client'

/** The relief image and where it lies in the toolpath's frame (mm). */
export interface ReliefImage {
  readonly href: string
  readonly x0: number
  readonly y0: number
  readonly x1: number
  readonly y1: number
  /** The worker's time for it (ms). */
  readonly ms: number
}

/** The relief of `toolpath` cut by the plan's tool copy `toolId` (`tool`), once made. */
export function useDecorRelief(
  toolpath: Toolpath | undefined,
  tool: Tool | undefined,
  toolId: string | undefined,
): ReliefImage | undefined {
  const tt = useMemo(
    () => (tool === undefined || toolId === undefined ? undefined : toolpathTool(tool, toolId)),
    [tool, toolId],
  )
  // a relief arriving re-renders
  const [, setArrived] = useState(0)
  const ready =
    toolpath === undefined || tt === undefined ? undefined : reliefClient.ready(toolpath, tt)
  useEffect(() => {
    if (toolpath === undefined || tt === undefined) return
    let live = true
    void reliefClient.relief(toolpath, tt).then(() => {
      if (live) setArrived((n) => n + 1)
    })
    return () => {
      live = false
    }
  }, [toolpath, tt])
  return useMemo(
    () =>
      ready?.href === undefined
        ? undefined
        : {
            href: ready.href,
            x0: ready.x0,
            y0: ready.y0,
            x1: ready.x1,
            y1: ready.y1,
            ms: ready.ms,
          },
    [ready],
  )
}
