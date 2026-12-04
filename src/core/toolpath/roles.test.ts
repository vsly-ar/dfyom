// Move roles at the source (DF225 R1): every generator and move writer sets a role on every move,
// the role oracle passes, and each generator uses the roles its strategy implies. The generators
// with toolpath goldens also have `*.roles.txt` goldens (`testing/golden.ts`); this file covers
// the rest (Line, mark, tile clipping) and the role vocabulary per generator.
// Doc: docs/modes/plan-v0.1.md#move-roles
import { describe, expect, it } from 'vitest'
import { expectOk } from '../../shared/testing/result'
import { arc, line, type Element } from '../geometry/2d/model'
import type { AnalyticContour as Contour, Shape } from '../geometry/model'
import { generateChamfer } from './chamfer'
import { generateDrilling } from './drilling'
import { generateFacing } from './facing'
import { generateLine, type LineOperation } from './line'
import { generateMark } from './mark'
import {
  MOVE_ROLES,
  ROLE_CLASS,
  type DrillingOperation,
  type MoveRole,
  type Toolpath,
} from './model'
import { generatePocket } from './pocket'
import { generateProfile } from './profile'
import { clipModeOf, clipToolpath, type TileClip } from './tile-clip'
import {
  chamferInput,
  chamferMill,
  drill,
  drillingInput,
  endMill,
  facingInput,
  HEIGHTS,
  lineInput,
  pocketInput,
  profileInput,
} from './testing/fixtures'
import { roleViolations } from './testing/rules'

const stock = { length: 60, width: 40, thickness: 6 }
const rect = (length: number, width: number, cornerRadius: number): Contour => ({
  kind: 'rectangle',
  length,
  width,
  cornerRadius,
})

/** The roles a toolpath uses (drill cycles as `drill`). */
const rolesOf = (tp: Toolpath): Set<MoveRole> =>
  new Set(tp.passes.flatMap((p) => p.moves.map((m) => (m.kind === 'drill' ? 'drill' : m.role))))

const pocketTp = (entry: 'helix' | 'ramp' | 'plunge', finishAllowance = 0.2) => {
  const op = {
    kind: 'pocket' as const,
    id: 'pocket1',
    onZ: 0,
    shape: { center: [30, 20] as [number, number], contour: rect(30, 16, 3) },
    depth: 2,
    floorRadius: 0,
  }
  const base = pocketInput(stock, op, endMill(6))
  return expectOk(
    generatePocket({ ...base, strategy: { ...base.strategy, entry, finishAllowance } }),
  )
}

const profileTp = (entry: 'ramp' | 'plunge') => {
  const op = {
    kind: 'profile' as const,
    id: 'profile1',
    shape: { center: [30, 20] as [number, number], contour: rect(20, 10, 2) },
    side: 'outside' as const,
    slotWidth: 4,
    tabs: { count: 2, width: 3, thickness: 1.5 },
  }
  const base = profileInput(stock, op, endMill(3))
  return expectOk(generateProfile({ ...base, strategy: { ...base.strategy, entry } }))
}

const hole = (bottom: DrillingOperation['bottom'], diameter = 6): DrillingOperation => ({
  kind: 'drilling',
  id: 'drill1',
  onZ: 0,
  center: [30, 20],
  diameter,
  bottom,
})

const chamferOp = {
  kind: 'chamfer' as const,
  id: 'chamfer1',
  onZ: 0,
  center: [30, 20] as [number, number],
  edgeOf: 'drill1',
  edgeDiameter: 6,
  diameter: 8,
  angle: 90,
}

const openShape = (elements: Element[]): Shape => ({
  center: [30, 20],
  contour: { kind: 'path', path: { elements } },
})
const lineOp = (
  paths: Shape[],
  depth: number,
  over: Partial<LineOperation> = {},
): LineOperation => ({
  kind: 'line',
  id: 'line1',
  onZ: 0,
  paths,
  depth: { start: depth, end: depth },
  cutter: { kind: 'vBit', diameter: 6, angle: 60, tipDiameter: 0 },
  ...over,
})
const curve = () => openShape([line([-20, 0], [5, 0]), arc([5, 0], [15, 0], [10, 0], true)])
const square = () =>
  openShape([
    line([-5, -5], [5, -5]),
    line([5, -5], [5, 5]),
    line([5, 5], [-5, 5]),
    line([-5, 5], [-5, -5]),
  ])
const vLine = (entry: 'ramp' | 'plunge', path: Shape) =>
  expectOk(generateLine(lineInput(stock, lineOp([path], 1.5), chamferMill(6, 60), { entry })))

/** Every generator case: its toolpath, the roles it must use and the roles it must not use. */
const cases: [string, () => Toolpath, MoveRole[], MoveRole[]][] = [
  [
    'facing, zigzag',
    () => expectOk(generateFacing(facingInput(stock, endMill(10)))),
    ['traverse', 'approach', 'cut', 'link', 'retract'],
    ['leadIn', 'drill'],
  ],
  [
    'pocket, helix entry, finishing',
    () => pocketTp('helix'),
    ['traverse', 'approach', 'ramp', 'cut', 'link', 'leadIn', 'leadOut', 'plunge', 'retract'],
    ['drill'],
  ],
  [
    'pocket, ramp entry',
    () => pocketTp('ramp', 0),
    ['traverse', 'approach', 'ramp', 'cut', 'link', 'retract'],
    ['plunge', 'leadIn', 'leadOut'],
  ],
  [
    'pocket, plunge entry',
    () => pocketTp('plunge', 0),
    ['plunge', 'cut', 'link', 'retract'],
    ['ramp'],
  ],
  [
    'profile, ramp entry, tabs, finishing',
    () => profileTp('ramp'),
    ['traverse', 'approach', 'ramp', 'cut', 'leadIn', 'leadOut', 'retract'],
    ['drill'],
  ],
  ['profile, plunge entry', () => profileTp('plunge'), ['plunge', 'cut', 'retract'], ['ramp']],
  [
    'drilling, peck cycle',
    () =>
      expectOk(
        generateDrilling(
          drillingInput(stock, hole({ kind: 'through' }), drill(6), {
            cycle: 'peck',
            peckDepth: 2,
            breakthrough: 0.5,
          }),
        ),
      ),
    ['traverse', 'approach', 'drill', 'retract'],
    ['cut', 'plunge', 'ramp'],
  ],
  [
    'drilling, helical boring',
    () =>
      expectOk(
        generateDrilling(
          drillingInput(stock, hole({ kind: 'flat', depth: 3 }, 10), endMill(6), {
            cycle: 'helix',
            helixPitch: 1.5,
            rampAngle: 3,
            breakthrough: 0.5,
            direction: 'climb',
          }),
        ),
      ),
    ['approach', 'ramp', 'cut', 'leadOut', 'retract'],
    ['drill', 'plunge'],
  ],
  [
    'chamfer, contour',
    () => expectOk(generateChamfer(chamferInput(stock, chamferOp, chamferMill(6)))),
    ['approach', 'cut', 'leadOut', 'retract'],
    ['drill'],
  ],
  [
    'chamfer, plunge',
    () =>
      expectOk(
        generateChamfer(chamferInput(stock, chamferOp, chamferMill(12), { entry: 'plunge' })),
      ),
    ['approach', 'plunge', 'retract'],
    ['cut', 'ramp'],
  ],
  [
    'Line, open, ramp-back',
    () => vLine('ramp', curve()),
    ['traverse', 'approach', 'ramp', 'cut', 'retract'],
    ['plunge', 'drill'],
  ],
  ['Line, open, plunge entry', () => vLine('plunge', curve()), ['plunge', 'cut'], ['ramp']],
  ['Line, closed', () => vLine('ramp', square()), ['approach', 'ramp', 'cut'], ['plunge']],
  [
    'Line, through (open ends entered from outside)',
    () =>
      expectOk(
        generateLine(
          lineInput(
            { length: 60, width: 40, thickness: 3 },
            lineOp(
              [
                {
                  center: [0, 0],
                  contour: { kind: 'path', path: { elements: [line([-5, 20], [65, 20])] } },
                },
              ],
              3.4,
              { cutter: { kind: 'flat', diameter: 6 }, through: true },
            ),
            endMill(6, 22),
            {},
            { stepdown: 1 },
          ),
        ),
      ),
    ['plunge', 'cut', 'retract'],
    ['ramp'],
  ],
  [
    'witness mark, a line',
    () =>
      expectOk(
        generateMark({
          planOperationId: 'mark',
          tool: chamferMill(6),
          cutting: { spindleSpeed: 16000, feedRate: 800, plungeRate: 200 },
          heights: HEIGHTS,
          stock,
          operation: { id: 'm1', from: [10, 10], to: [20, 10], depth: 0.5 },
          strategy: {},
        }),
      ),
    ['traverse', 'approach', 'plunge', 'cut', 'retract'],
    [],
  ],
]

describe('move roles at the source (DF225 R1)', () => {
  it('ROLE_CLASS sorts the ten roles into three classes', () => {
    expect(MOVE_ROLES).toHaveLength(10)
    expect(MOVE_ROLES.filter((r) => ROLE_CLASS[r] === 'nonCutting')).toEqual([
      'approach',
      'retract',
      'traverse',
    ])
    expect(MOVE_ROLES.filter((r) => ROLE_CLASS[r] === 'cutting')).toEqual(['cut', 'drill'])
  })

  it.each(cases)('%s: every move has a role matching it', (_, make, has, hasNot) => {
    const tp = make()
    expect(roleViolations(tp)).toEqual([])
    const roles = rolesOf(tp)
    for (const r of has) expect(roles, r).toContain(r)
    for (const r of hasNot) expect(roles, r).not.toContain(r)
  })

  it('every rapid is non-cutting; no fed move is a traverse', () => {
    for (const [, make] of cases)
      for (const m of make().passes.flatMap((p) => p.moves)) {
        if (m.kind === 'rapid') expect(['approach', 'retract', 'traverse']).toContain(m.role)
        else if (m.kind !== 'drill') expect(m.role).not.toBe('traverse')
      }
  })
})

describe('tile clipping keeps and sets roles (DF225 R1)', () => {
  const tile = (from: number | undefined, to: number | undefined, deferred = false): TileClip => ({
    axis: 0,
    ...(from === undefined ? {} : { from }),
    ...(to === undefined ? {} : { to }),
    reachFrom: -100,
    reachTo: 200,
    seam: 0.5,
    lead: 4,
    ...(deferred ? { deferred } : {}),
  })
  const kinds: [string, string, () => Toolpath][] = [
    ['pocket', 'pocket', () => pocketTp('helix')],
    ['profile', 'profile', () => profileTp('ramp')],
    ['facing', 'facing', () => expectOk(generateFacing(facingInput(stock, endMill(10))))],
    ['Line', 'line', () => vLine('ramp', curve())],
    [
      'chamfer',
      'chamfer',
      () => expectOk(generateChamfer(chamferInput(stock, chamferOp, chamferMill(6)))),
    ],
  ]

  it.each(kinds)('%s split at X 30: both tiles pass the role oracle', (_, kind, make) => {
    const tp = make()
    for (const deferred of [false, true])
      for (const clip of [tile(undefined, 30, deferred), tile(30, undefined, deferred)]) {
        const out = clipToolpath(tp, clip, clipModeOf(kind), undefined, 1.5)
        expect(roleViolations(out)).toEqual([])
      }
  })

  it('a re-entry ramps in; its links retract, traverse and approach', () => {
    const out = clipToolpath(profileTp('plunge'), tile(30, undefined), 'path')
    const roles = rolesOf(out)
    for (const r of ['retract', 'traverse', 'approach', 'ramp'] as const) expect(roles).toContain(r)
    expect(roleViolations(out)).toEqual([])
  })
})
