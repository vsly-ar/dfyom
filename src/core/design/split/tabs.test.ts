// DF1640: the tabs of a split part's pieces keep off the joint line, the keys and the sockets when
// another place holds; else they stay and `tabsOnJoint` says so.
// Spec: docs/modes/split-parts.md#tabs-off-the-joints-df1640
import { describe, expect, it } from 'vitest'
import { expectOk } from '../../../shared/testing/result'
import { chainSampler, closestOnChains } from '../../geometry/2d/measure'
import { nodeRegion2d } from '../../geometry/2d/testing/node-wasm'
import { profileChain } from '../../geometry/outline'
import { resolveProfileTabs } from '../../geometry/tab-hold'
import { designSetup, type DesignSetup } from '../design.fixture'
import { toGeometryInput } from '../geometry-input'
import { loadPart } from '../load'
import type { PartDTO } from '../part.dto'
import { PANEL_LINE, PANEL_STOCK, panelCommands } from './split.fixture'

const region2d = nodeRegion2d()

const pieces = (s: DesignSetup): PartDTO[] =>
  Object.values(s.d.doc.parts)
    .filter((p) => p.derivedFrom?.partId === s.partId)
    .sort((a, b) => a.derivedFrom!.index - b.derivedFrom!.index)

const mm = (q: { exact: { num: string; den: string } }) =>
  Number(BigInt(q.exact.num)) / Number(BigInt(q.exact.den))

const outlineOf = (s: DesignSetup, partId: string) => {
  const l = expectOk(loadPart(s.d.doc, partId, 'test'))
  const g = expectOk(toGeometryInput(l.part, l.stock, region2d, l.snapshots))
  const op = g.operations.find((o) => o.kind === 'profile' && o.id.endsWith('_outline'))
  if (op?.kind !== 'profile') throw new Error('no outline')
  return { op, stock: g.stock }
}

/** Tab centres of a piece (part frame of the source). */
function centres(s: DesignSetup, piece: PartDTO): { at: [number, number]; width: number }[] {
  const { op, stock } = outlineOf(s, piece.id)
  const at = chainSampler(profileChain(op).chain, true)
  const [ox, oy] = piece.offset!.map(mm)
  return resolveProfileTabs(op, stock).centres.map((c) => {
    const [x, y] = expectOk(at(c)).point
    return { at: [x - ox!, y - oy!], width: op.tabs.width }
  })
}

async function panel(joint: string) {
  const s = await designSetup({ stock: PANEL_STOCK, services: { region2d } })
  for (const [name, args] of panelCommands(s.partId)) await s.run(name, args)
  const source = outlineLoop(s)
  const r = (await s.run('design.split.set', {
    partId: s.partId,
    split: { lines: [PANEL_LINE], joint },
  })) as { findings: { params: Record<string, unknown> }[] }
  return { s, source, findings: r.findings }
}

function outlineLoop(s: DesignSetup) {
  const l = expectOk(loadPart(s.d.doc, s.partId, 'test'))
  const g = expectOk(toGeometryInput(l.part, l.stock, region2d, l.snapshots))
  const op = g.operations.find((o) => o.kind === 'profile' && o.depth === undefined)
  if (op?.kind !== 'profile') throw new Error('no outline')
  return profileChain(op).chain
}

describe('tabs of the pieces (DF1640)', () => {
  it.each(['butt', 'puzzle', 'dovetail'])('keep off the joint: %s', async (joint) => {
    const { s, source, findings } = await panel(joint)
    for (const p of pieces(s)) {
      const tabs = centres(s, p)
      expect(tabs.length).toBeGreaterThanOrEqual(2)
      for (const { at } of tabs)
        expect(closestOnChains([source], at)!.distance, `${p.name} ${at}`).toBeLessThan(0.02)
    }
    expect(findings.filter((f) => f.params['rule'] === 'tabsOnJoint')).toEqual([])
  })

  it('a second write of the same split changes no piece', async () => {
    const { s } = await panel('puzzle')
    const before = pieces(s)
    await s.run('design.split.set', {
      partId: s.partId,
      split: { lines: [PANEL_LINE], joint: 'puzzle' },
    })
    expect(pieces(s)).toEqual(before)
  })

  it('a piece of joints only keeps its tabs, and the split says so', async () => {
    const s = await designSetup({ stock: PANEL_STOCK, services: { region2d } })
    for (const [name, args] of panelCommands(s.partId)) await s.run(name, args)
    const lines = [
      { axis: 'x', at: '205' },
      { axis: 'x', at: '405' },
      { axis: 'y', at: '140' },
      { axis: 'y', at: '270' },
    ]
    const r = (await s.run('design.split.set', { partId: s.partId, split: { lines } })) as {
      findings: { severity: string; params: Record<string, unknown> }[]
    }
    const on = r.findings.filter((f) => f.params['rule'] === 'tabsOnJoint')
    expect(on).toMatchObject([{ severity: 'info', params: { pieces: [5] } }])
    const middle = pieces(s).find((p) => p.derivedFrom!.index === 5)!
    expect(on[0]!.params['count']).toBe(centres(s, middle).length)
  })
})
