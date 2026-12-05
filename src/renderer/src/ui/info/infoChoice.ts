// Adopted from cnc-code `src/ui/infoChoice.ts` (as-is). Which view an active (i) opens on a click
// (docs/conventions/info-tips.md#active-i). Plain functions, so the rule is tested without React.

/** What `resolveView` needs of a view: its key (`ActiveView.key`, else its kind). */
export interface KeyedView {
  kind: string
  key?: string
}

export const viewKey = (v: KeyedView): string => v.key ?? v.kind

/**
 * Index of the view to open: the remembered one when it still exists, else the first. -1 for
 * no views.
 */
export function resolveView(views: readonly KeyedView[], remembered: string | undefined): number {
  if (views.length === 0) return -1
  const i = remembered === undefined ? -1 : views.findIndex((v) => viewKey(v) === remembered)
  return i < 0 ? 0 : i
}

/**
 * The remembered picks after choosing `key` for the (i) `id`. Choosing the first view forgets
 * the pick (it is the default anyway), so the settings only list real changes.
 */
export function chooseView(
  choices: Readonly<Record<string, string>>,
  id: string,
  views: readonly KeyedView[],
  key: string,
): Record<string, string> {
  const next = { ...choices }
  if (views[0] && viewKey(views[0]) === key) delete next[id]
  else next[id] = key
  return next
}
