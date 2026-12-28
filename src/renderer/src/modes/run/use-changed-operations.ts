// DF1629: the operations the last run finished that the plan cuts otherwise now, for Run's list:
// asked of main, which compares the toolpaths (`run.operations.changed`), once no job runs, and
// again after an edit of the project.
// Doc: docs/modes/run-operations.md#a-finished-operation-changed-since-df1629
import { useEffect, useState } from 'react'
import type { ProjectDoc } from '../../../../core/project/document'
import type { OperationRecord } from '../../../../core/run/operation-record'
import { useShell } from '../../shell/ShellContext'

const NONE: ReadonlySet<string> = new Set()
/** After the last edit of a stretch (a drag, a typed value). */
const SETTLE_MS = 300

export function useChangedOperations(
  doc: ProjectDoc | undefined,
  planId: string | undefined,
  /** The run's record; undefined while a job runs. */
  record: OperationRecord | undefined,
): ReadonlySet<string> {
  const { bridge } = useShell()
  const [found, setFound] = useState<{ readonly of: string; readonly ids: ReadonlySet<string> }>()
  const setupId = record?.plan?.setupId
  const finished = record?.operations.some((e) => e.status === 'done' && e.moves !== undefined)
  const of =
    planId === undefined || setupId === undefined || finished !== true
      ? undefined
      : `${record!.jobId} ${planId} ${setupId}`
  useEffect(() => {
    if (of === undefined || doc === undefined) return
    let live = true
    const timer = setTimeout(() => {
      void bridge.call('run.operations.changed', { planId, setupId }).then((r) => {
        // a plan that cannot be compared now claims nothing; its own findings say why
        if (live)
          setFound({
            of,
            ids: new Set(r.ok ? (r.value as { operationIds: string[] }).operationIds : []),
          })
      })
    }, SETTLE_MS)
    return () => {
      live = false
      clearTimeout(timer)
    }
  }, [bridge, doc, of, planId, setupId])
  return of !== undefined && found?.of === of ? found.ids : NONE
}
