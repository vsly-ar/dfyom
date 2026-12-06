// Component test helper for the Design feature inspectors' help-tip coverage (DF229 HL6): runs
// `untipped` over an inspector, leaving out the shared fields that other HL6 areas own (the tool
// fields, Cut, Round, the Already cut mark) and the Clones draft's source pick list.
// Doc: docs/plans/proposal-help-tips.md#27-tests
import { untipped } from './help-coverage'

/** Shared controls tipped by their own components (HL6 operations), not by the feature forms. */
const SHARED =
  '[data-feature-field^="tool"], [data-feature-field$=".tool"], [data-feature-field$="Tool"], [data-feature-field="chamfer.bottomTool"], [data-feature-field="cell.round"], [data-feature-field="cut"], [data-already-cut], [data-source-picks]'

/** `untipped` over a feature inspector, the shared controls left out. */
export function untippedFeature(
  scope: HTMLElement,
  exempt: (el: HTMLElement) => boolean = () => false,
): { missing: string[]; checked: number } {
  return untipped(
    scope,
    (el) => el.closest(SHARED) !== null || /Already cut/.test(name(el)) || exempt(el),
  )
}

const name = (el: HTMLElement): string =>
  el.getAttribute('aria-label') ?? (el as HTMLInputElement).labels?.[0]?.textContent ?? ''
