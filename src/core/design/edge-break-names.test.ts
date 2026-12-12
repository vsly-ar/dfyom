// DF641 (UX audit 2026-12-12 H1): an edge break's owned chamfers are named by the edge they
// break ("Fillet 1 · Pocket 1 · rim", "… · Bolt hole 1 · counterbore · copy 2"), never by their
// role ("edge1"), so no finding, plan row or toast that names one shows an internal id; the names
// follow a renamed edge break and a renamed edge.
// Spec: docs/plans/proposal-edge-finishes.md#clones (Roles and names)
import { describe, expect, it } from 'vitest'
import { expectOk } from '../../shared/testing/result'
import { uiSource } from '../commands/testing'
import { nodeRegion2d } from '../geometry/2d/testing/node-wasm'
import type { DfmWarning } from '../geometry/model'
import { groupInstances, planOperationLabel } from '../plan/labels'
import { designSetup, type DesignSetup } from './design.fixture'

const ui = uiSource()
const region2d = nodeRegion2d()
const warnings = (s: DesignSetup) =>
  (
    expectOk(s.d.query('design.warning.list', { partId: s.partId }, ui)).value as {
      warnings: DfmWarning[]
    }
  ).warnings

const ROLE_ID = /\bedge\d/

/** A pocket, an outside profile and a counterbored hole cloned × 3, as the audit's lid. */
async function lid(s: DesignSetup) {
  await s.run('design.pocket.add', {
    partId: s.partId,
    shape: { kind: 'rectangle', center: ['40', '40'], length: '20', width: '12' },
    depth: '4',
  })
  await s.run('design.profile.add', {
    partId: s.partId,
    shape: { kind: 'rectangle', center: ['50', '40'], length: '96', width: '76' },
    side: 'outside',
  })
  await s.run('design.hole.add', {
    partId: s.partId,
    center: ['20', '70'],
    fastener: 'M4',
    type: 'counterbore',
  })
  await s.run('design.clones.add', {
    partId: s.partId,
    source: { featureId: 'hole1' },
    rows: [{ kind: 'offset', count: 2, du: '25', dv: '0' }],
  })
}

const ownedNames = (s: DesignSetup, featureId = 'edgeBreak1') =>
  s
    .part()
    .operations.filter((o) => o.featureId === featureId)
    .map((o) => o.name)

describe('edge break chamfer names (DF641)', () => {
  it('names each owned chamfer by its edge, a copy by its number', async () => {
    const s = await designSetup({ services: { region2d } })
    await lid(s)
    await s.run('design.edgeBreak.add', {
      partId: s.partId,
      form: 'fillet',
      radius: '1',
      targets: [{ edgeOf: 'pocket1' }, { edgeOf: 'hole1_counterbore' }, { edgeOf: 'profile1' }],
    })
    expect(ownedNames(s)).toEqual([
      'Fillet 1 · Pocket 1 · rim',
      'Fillet 1 · Bolt hole 1 · counterbore',
      'Fillet 1 · Bolt hole 1 · counterbore · copy 2',
      'Fillet 1 · Bolt hole 1 · counterbore · copy 3',
      'Fillet 1 · Profile 1 · outline',
    ])
    // no finding, plan row or instance names a role
    const ws = warnings(s)
    expect(ws.length).toBeGreaterThan(0)
    for (const w of ws) expect(w.message).not.toMatch(ROLE_ID)
    const part = s.part()
    const ids = part.operations.filter((o) => o.featureId === 'edgeBreak1').map((o) => o.id)
    expect(planOperationLabel(part, ids)).not.toMatch(ROLE_ID)
    const rows = groupInstances(part, ids).instances.map((i) => i.name)
    expect(rows).toEqual([
      'Pocket 1 · rim',
      'Bolt hole 1 · counterbore',
      'Bolt hole 1 · counterbore · copy 2',
      'Bolt hole 1 · counterbore · copy 3',
      'Profile 1 · outline',
    ])
  })

  it('stock sides and single sides of a loop', async () => {
    const s = await designSetup({ services: { region2d } })
    await lid(s)
    await s.run('design.edgeBreak.add', {
      partId: s.partId,
      width: '0.5',
      targets: [
        { edgeOf: 'stock.top', sides: [0, 1] },
        { edgeOf: 'pocket1', loops: [0], sides: [1], sideCount: 4 },
      ],
    })
    expect(ownedNames(s)).toEqual([
      'Chamfer 1 · Stock top · front, right',
      'Chamfer 1 · Pocket 1 · rim · side 2',
    ])
  })

  it('follows a renamed edge break and a renamed edge; a name of the user’s stays', async () => {
    const s = await designSetup({ services: { region2d } })
    await lid(s)
    await s.run('design.edgeBreak.add', {
      partId: s.partId,
      width: '0.5',
      targets: [{ edgeOf: 'pocket1' }, { edgeOf: 'profile1' }],
    })
    await s.run('design.edgeBreak.update', {
      partId: s.partId,
      featureId: 'edgeBreak1',
      name: 'Top chamfers',
    })
    await s.run('design.pocket.update', {
      partId: s.partId,
      operationId: 'pocket1',
      name: 'Lid pocket',
    })
    expect(ownedNames(s)).toEqual([
      'Top chamfers · Lid pocket · rim',
      'Top chamfers · Profile 1 · outline',
    ])
  })
})
