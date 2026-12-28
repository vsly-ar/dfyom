// "Recreate operations…" after Add (hardening DF546, UX audit 3 H3 and M9): the done state's
// strings. The dialog's other strings stay in `import.ts` (`importMessages.recreate`).
// Doc: docs/conventions/ui.md#import-files-v06-im9

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`

export const recreateMessages = {
  /** The done state's status line: how many operations were added (and Compare is on). */
  added: (n: number, replaced = 0) =>
    replaced === 0
      ? `${plural(n, 'operation', 'operations')} added`
      : replaced === n
        ? `${plural(n, 'operation', 'operations')} replaced`
        : `${n - replaced} added, ${replaced} replaced`,
  /** The heading over the design findings of the added operations. */
  findings: 'Findings',
  /** (i) under the heading: where the findings come from and what to do. */
  findingsHint:
    'Design checks of the operations just added. Fix them in the inspector, or undo the add (one step).',
  /** (i) under the heading while the checked rows are previewed (DF591). */
  previewHint:
    'Design and geometry checks of the checked suggestions, as they sit on the part now. Uncheck a row, or fix it after Add.',
  /** No finding on the added operations. */
  noFindings: 'No findings',
  /** The library has no tools: one action adds the starter set. */
  noTools: 'No tools in the library',
  addStarterTools: 'Add starter tools',
  starterAdded: 'Starter tools added',
  done: 'Done',
}
