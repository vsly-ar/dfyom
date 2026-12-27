// Sending recognised operations (v0.6 IM9): placeholders filled, rows chosen, dependencies, a
// refusal stops the run. The full tray rebuild is in reference-operations.test.ts.
// Spec: docs/modes/import.md#recognition-from-a-model-to-operations
import { describe, expect, it } from 'vitest'
import { fail, Ok } from '../../shared/result'
import { expectErrCode, expectOk } from '../../shared/testing/result'
import type { RecognisedOperation } from './reference-operations'
import { fillSuggestion, recreateOperations, rowNeeds } from './reference-suggest'

const row = (over: Partial<RecognisedOperation['suggest']>): RecognisedOperation => ({
  kind: 'pocket',
  role: 'pocket',
  face: 'stock.top',
  suggest: { command: 'design.pocket.add', args: {}, ...over },
})

describe('recognised operations sent', () => {
  it('fills $from, $placeAt and $op:n, deep in arrays and objects', () => {
    const filled = fillSuggestion(
      { shape: { kind: 'named', shapeId: '$from' }, center: '$placeAt', of: ['$op:1', 'x'] },
      { shapeId: 's1', center: [10, 20.5], opIds: ['o0', 'o1'] },
    )
    expect(filled).toEqual({
      shape: { kind: 'named', shapeId: 's1' },
      center: ['10 mm', '20.5 mm'],
      of: ['o1', 'x'],
    })
    expect(fillSuggestion('$op:4', { opIds: [] })).toBe('$op:4')
    expect(rowNeeds(row({ args: { edgeOf: '$op:0', also: ['$op:2'] } }))).toEqual([0, 2])
  })

  it("fills $op:n.floor with the operation's floor surface, a need of the row (DF188)", () => {
    expect(fillSuggestion({ on: '$op:1.floor' }, { opIds: ['o0', 'facing2'] })).toEqual({
      on: 'facing2.floor',
    })
    expect(fillSuggestion('$op:3.floor', { opIds: [] })).toBe('$op:3.floor')
    expect(rowNeeds(row({ args: { on: '$op:1.floor', depth: '6' } }))).toEqual([1])
  })

  it('sends the chosen rows in order (from first), with also and clones; one refusal stops it', async () => {
    const rows = [
      row({ from: { face: 'stock.top' }, args: { shape: '$from', center: '$placeAt' } }),
      row({ command: 'design.hole.add', args: { d: 1 }, also: [{ d: 2 }] }),
      row({ command: 'design.chamfer.add', args: { edgeOf: '$op:0' }, clones: { rows: [] } }),
    ]
    const sent: [string, Record<string, unknown>][] = []
    let n = 0
    const send = (command: string, args: Record<string, unknown>) => {
      sent.push([command, args])
      return Promise.resolve(
        Ok(
          command === 'design.shape.import'
            ? { shapeIds: ['sh'], section: { shapes: [{ placeAt: { center: [1, 2] } }] } }
            : { operationId: `op${n++}` },
        ),
      )
    }
    expect(expectOk(await recreateOperations(rows, new Set([0, 2]), 'p', send))).toBe(2)
    expect(sent).toEqual([
      ['design.shape.import', { partId: 'p', from: { face: 'stock.top' } }],
      ['design.pocket.add', { partId: 'p', shape: 'sh', center: ['1 mm', '2 mm'] }],
      ['design.chamfer.add', { partId: 'p', edgeOf: 'op0' }],
      ['design.clones.add', { partId: 'p', source: { operationIds: ['op1'] }, rows: [] }],
    ])
    sent.length = 0
    const at: number[] = []
    const refused = await recreateOperations(
      rows,
      new Set([1, 2]),
      'p',
      (c, a) =>
        c === 'design.hole.add' && a['d'] === 2
          ? Promise.resolve(fail('input.malformed', 'no'))
          : send(c, a),
      (row) => at.push(row),
    )
    expect(at).toEqual([1])
    expectErrCode(refused, 'input.malformed')
    expect(sent.map((s) => s[0])).toEqual(['design.hole.add'])
  })
})
