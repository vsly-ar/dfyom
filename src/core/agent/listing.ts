/**
 * What `tools/list` leaves out (`--tools all`). A function that is not listed is as callable as
 * any other: `api_search` finds it by ordinary words and gives its arguments, `execute` calls it
 * (`confirm` with `confirm: true`), and these three are listed. So the listing holds what a common
 * job needs before anyone would search.
 *
 * This is the way to make room: a new function that is not part of a common job goes here (or has
 * `listed: false` where it is defined); do not cut descriptions to squeeze it in, and do not raise
 * `TOOLS_LIST_BUDGET_CHARS`. Machine and run commands must stay listed, because scripts refuse
 * them (tools.test.ts checks it).
 * Doc: docs/architecture/llm-api.md#what-the-listing-leaves-out
 */
import type { AnyCommand, AnyQueryDef } from '../commands/define'

export const FOUND_BY_SEARCH: ReadonlySet<string> = new Set([
  // set up once per machine or shop, by the user in the app
  'library.machine.add',
  'library.machine.update',
  'library.machine.settings.preview',
  'library.workholding.add',
  'library.workholding.update',
  'library.cuttingPreset.add',
  'library.cuttingPreset.update',
  // a plan that no longer follows its design
  'plan.design.operation.update',
  'plan.design.operation.revert',
  // parts longer than the machine, glued layers, marks for a second setup
  'design.split.set',
  'design.split.suggest',
  'design.split.testFit',
  'design.joint.set',
  'plan.aid.set',
])

/** Whether `tools/list` has the function. */
export function isListed(def: AnyCommand | AnyQueryDef): boolean {
  return !('listed' in def && def.listed === false) && !FOUND_BY_SEARCH.has(def.name)
}
