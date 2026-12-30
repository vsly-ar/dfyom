// The navigator's Overrides (M6; DF1674 RS3 moved them from the inspector, so they are in reach in a
// narrow window too). Doc: docs/modes/run-layout.md#left-and-right-df1674
import { useShallow } from 'zustand/react/shallow'
import type { ProjectDoc } from '../../../../core/project/document'
import { useHotkey } from '../../shell/app-hotkeys'
import { OverridesSection, useMachineOverrideLimits } from './OverridesSection'
import { useRun, useRunStore, useRunUnits } from './run-store'
import type { FoldState } from './run-view'
import { useSettledStatus } from './settled-status'

/** The overrides beside the programmed feed and speed, which change with the lines (DF906). */
export function RunOverrides({
  doc,
  fold,
}: {
  doc: ProjectDoc | undefined
  fold: FoldState
}): React.JSX.Element {
  const store = useRunStore()
  const settled = useSettledStatus()
  const programmed = useRun(useShallow((s) => s.status.job?.programmed))
  const { job, ...rest } = settled
  return (
    <OverridesSection
      status={
        job === undefined || programmed === undefined
          ? settled
          : { ...rest, job: { ...job, programmed } }
      }
      onChange={(c) => store.getState().override(c)}
      machine={useMachineOverrideLimits(doc)}
      units={useRunUnits(doc)}
      feedDownKey={useHotkey('feedDown')}
      fold={fold}
    />
  )
}
