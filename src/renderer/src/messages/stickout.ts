// A tool's stickout in the plan (hardening DF945): the one value Plan, Run and the exported program
// show, and the (i)'s words: what decides it and how far the tool goes out.
// Doc: docs/modes/plan-v0.1.md#stickout-in-the-plan-df945
import type { UnitSystem } from '../../../core/project/document'
import { formatNumber } from '../../../core/post/grbl/format'

/** "27 mm", `1.0625"`: the decimals the exported program writes, so both show the same number. */
export const stickoutValue = (mm: number, units: UnitSystem): string =>
  units === 'mm' ? `${formatNumber(mm, 2)} mm` : `${formatNumber(mm / 25.4, 4)}"`

export const stickoutMessages = {
  label: 'Stickout',
  /** "Stickout 27 mm", "Stickout 27 mm · exact" where a laser's focus counts from the tool's tip. */
  text: (value: string, exact = false) => `Stickout ${value}${exact ? ' · exact' : ''}`,
  /** The same after a tool's name. */
  after: (value: string, exact = false) => ` · stickout ${value}${exact ? ' · exact' : ''}`,
  what: 'From the collet nut to the tool’s tip.',
  exact: 'The laser’s focus counts from this tool’s tip: no longer and no shorter.',
  set: (recommended: string) => `Set in the plan. Recommended: ${recommended}.`,
  why: {
    cut: (operation: string) => `${operation} cuts deepest: 5 mm stay free under the collet nut.`,
    workholding: (part: 'nut' | 'body', item: string) =>
      `The ${part === 'nut' ? 'collet nut' : 'spindle body'} must clear ${item}.`,
    /** SF7: without the module the tool is set shorter. */
    module: (item?: string) =>
      `The laser module beside the spindle must clear ${item ?? 'the stock'}. Taken off for the milling, the tool goes out less.`,
    min: 'The least this tool goes out: the collet stays off the flutes.',
    max: 'The most this tool goes out: enough shank stays in the collet.',
    stop: 'The shank ends at the bottom of the collet bore: it goes no further in.',
  },
  range: (min: string, max: string) =>
    min === max ? `This tool goes ${min} out.` : `This tool goes ${min} to ${max} out.`,
} as const
