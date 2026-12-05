// The scope of Run's active (i) views (hardening DF228 RL6): the chosen plan and setup. Choosing
// another closes every open inline view in the navigator, the inspector and the dock
// (docs/conventions/info-tips.md#active-i: "they close when the selection or mode changes"; leaving
// Run unmounts them).
import type { ReactNode } from 'react'
import { InfoScope } from '../../ui'
import { useRun } from './run-store'

export function RunInfoScope({ children }: { children: ReactNode }): React.JSX.Element {
  const scope = useRun((s) => `${s.planId ?? ''}|${s.setupId ?? ''}`)
  return <InfoScope value={scope}>{children}</InfoScope>
}
