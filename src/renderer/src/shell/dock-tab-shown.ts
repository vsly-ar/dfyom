// Whether the dock tab around a component is shown (hardening DF690): `ViewportDock` keeps every
// tab's content mounted (RL2), and a tab no pane shows provides `false`. A store hook may hold
// its view still there (the run store's `useRun`), so a status push does not re-render content
// nobody sees; it catches up when the tab shows. The closed Start run? dialog holds still the same
// way (DF906, `RunDialogs`). Elsewhere: always `true`.
// Doc: docs/modes/run-layout.md#implementation-rl2
import { createContext } from 'react'

export const DockTabShown = createContext(true)
