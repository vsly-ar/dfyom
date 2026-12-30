import { describe, expect, it } from 'vitest'
import { errorSentence } from './refusal'

const refused = (message: string, rule: string, path = 'op3') => ({
  code: 'plan.check' as const,
  message,
  issues: [{ path: [path], rule, message }],
})

describe('errorSentence (DF1647)', () => {
  it.each([
    ['Pocket 1 (op3): no tool assigned', 'noTool', 'Pocket 1: no tool assigned.'],
    [
      'Pocket 1 (op3): feed rate is not resolved: enter a value or pick a preset (plan_operation_update)',
      'unresolved',
      'Pocket 1: feed rate is not resolved: enter a value or pick a preset.',
    ],
    [
      "Pocket 1 is marked as cut: clear the plan's marks (plan.cutMarks.clear) to cut it",
      'cutPassNewPiece',
      "Pocket 1 is marked as cut: clear the plan's marks to cut it.",
    ],
    [
      'Top is cut: every operation is already cut',
      'allCut',
      'Top is cut: every operation is already cut.',
    ],
    ['the tool (Ø 6 mm) is too wide', 'pocketSize', 'The tool (Ø 6 mm) is too wide.'],
  ])('a plan check says its own reason: %s', (message, rule, said) => {
    expect(errorSentence(refused(message, rule))).toBe(said)
  })

  it('any other code, or a check without a message, its general sentence', () => {
    expect(errorSentence({ code: 'persist.io', message: 'EACCES', issues: [] })).toBe(
      'The file could not be read or written.',
    )
    expect(errorSentence(refused('', 'x'))).toBe(
      'A check of the plan failed. Its errors are listed in Plan.',
    )
  })
})
