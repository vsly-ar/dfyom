// @module-tag heavy
/**
 * Resume points and the lead-in (hardening DF129, slice RC2): the modal state at a line, the
 * resume points and findings of DFYOM goldens and the DF93 sample files, the suggestion, the
 * lead-in's lines, and on the virtual machine: a program resumed at each resume point moves exactly
 * as the full program from that line on and ends Idle. DF225 U3: a DFYOM program's pass starts by
 * role (the first approach before each entry), the role-aware ramp finding and the line map
 * shifted with a resumed program; the heuristics stay for files.
 * Doc: docs/modes/run-recovery.md#choosing-where-to-resume, #the-lead-in, #implementation-rc2,
 * #resume-points-by-role-hardening-df225-u3
 */
import { describe, expect, it } from 'vitest'
import { expectErrCode, expectOk } from '../../shared/testing/result'
import { exportProgram, programToolChanges, type ProgramExport } from '../post/export'
import { NO_ROLE, roleCode, roleOfCode } from '../post/program'
import { ROLE_CLASS } from '../toolpath/model'
import { exportInput, operation, OPTS, testMachine, testPartExport } from '../post/post.fixture'
import type { Loop } from '../geometry/2d/model'
import { len } from '../library/library.fixture'
import { circle, hole, rect } from '../geometry/2d/testing/fixtures'
import { nodeRegion2d } from '../geometry/2d/testing/node-wasm'
import { generatePocket } from '../toolpath/pocket'
import { generateRegionProfile } from '../toolpath/region-profile'
import { generateRegionPocket } from '../toolpath/region-pocket'
import { cutting, endMill, HEIGHTS, pocketInput, RATES } from '../toolpath/testing/fixtures'
import { Heightmap } from '../toolpath/testing/oracles'
import { cuttingLevels } from '../toolpath/testing/rules'
import { prepareGcodeFile } from './gcode-file'
import { machineTopZ } from './goto'
import { envelopeOf } from './grbl/envelope'
import { GrblEmulator } from './grbl/emulator/emulator'
import { machineSettings } from './grbl/emulator/settings'
import { connected, drive, HOUR, start, until } from './grbl/sender.fixture'
import type { SenderProgram } from './grbl/sender'
import { originalLine } from './interruption'
import { operationEndAt } from './operations'
import {
  FILE_SPIN_UP_SECONDS,
  initialModal,
  programHash,
  resumeFindings,
  resumePoints,
  resumeProgram,
  scanProgram,
  stepModal,
  stopResumePoint,
  suggestResume,
  type LeadInOptions,
  type ResumePoint,
} from './recovery'

type V3 = readonly [number, number, number]

// core stays environment-neutral (no node: imports, eslint): the built-in fs as gcode-file.test.ts
const fs = (
  globalThis as unknown as {
    process: { getBuiltinModule(id: 'node:fs'): { readFileSync(p: URL, e: 'utf8'): string } }
  }
).process.getBuiltinModule('node:fs')
const read = (path: string) => fs.readFileSync(new URL(path, import.meta.url), 'utf8')
/** A DF93 sample or a golden program, prepared as a file run prepares it. */
const fileProgram = (path: string): SenderProgram => {
  const f = prepareGcodeFile(read(path))
  return { lines: f.lines, sections: f.sections }
}
const SAMPLES = ['fusion-grbl.nc', 'estlcam.nc', 'gsender-style.nc', 'dfyom-export.nc'].map(
  (n) => `./__fixtures__/${n}`,
)
const GOLDEN = {
  pocket: '../plan/__golden__/pocket-roughing.nc',
  profile: '../plan/__golden__/profile-roughing.nc',
  helix: '../post/grbl/__golden__/pocket-circle-helix.nc',
  tools: '../post/grbl/__golden__/multi-tool.nc',
  inch: '../post/grbl/__golden__/multi-tool-inch-manual-spindle.nc',
}

const machine = testMachine()
const envelope = envelopeOf(machineSettings(machine))!
/** A DFYOM export as Run gets it, with the line map (`senderProgram` in `run/job.ts`). */
const mapped = (e: ProgramExport): SenderProgram => ({
  lines: e.lines,
  sections: [],
  lineRoles: e.lineRoles,
  lineOps: e.lineOps,
  toolChanges: programToolChanges(e),
})
const testPart = mapped(expectOk(exportProgram(testPartExport(machine), OPTS)))
const OPTS_FILE: LeadInOptions = {
  topZ: machineTopZ(envelope),
  spinUpSeconds: FILE_SPIN_UP_SECONDS,
  spindleControl: 'gcode',
}

describe('the modal state at a line', () => {
  it('adds the plane and the coolant to the parser state; a program end switches coolant off', () => {
    let s = initialModal()
    for (const l of ['G20 G91 G17', 'M8', 'M7 (mist too)', 'G1 X1 F10']) s = stepModal(s, l).state
    expect(s.plane).toBe(17)
    expect(s.coolant).toEqual({ mist: true, flood: true })
    expect(s.parser).toMatchObject({ metric: false, absolute: false, motion: 1, feed: 254 })
    expect(stepModal(s, 'M9').state.coolant).toEqual({ mist: false, flood: false })
    expect(stepModal(s, 'M30').state.coolant).toEqual({ mist: false, flood: false })
    // a refused line leaves the state as it was
    expect(stepModal(s, 'G18').state).toBe(s)
  })

  it('scans units, distance, WCS position, tool, spindle, feed, rapid height and plunge feed', () => {
    const scan = scanProgram(fileProgram(SAMPLES[0]!).lines)
    const at = scan.find((l) => l.line === resumePoints(scan)[1]!.line)!
    expect(at.tool).toMatchObject({ n: 2 })
    expect(at.before.parser).toMatchObject({ metric: true, absolute: true, spindle: 'cw' })
    expect(at.before.parser.spindleSpeed).toBe(20000)
    expect(at.start).toEqual([5, 5, 15])
    expect(at.rapidZ).toBe(15)
    // the coolant went off with M9 before the second tool
    expect(at.before.coolant).toEqual({ mist: false, flood: false })
    const first = scan.find((l) => l.line === resumePoints(scan)[0]!.line)!
    expect(first.before.coolant).toEqual({ mist: false, flood: true })
    // a G53 move leaves Z unknown until the program sets it again
    const g53 = scanProgram([
      'G21 G90',
      'G0 X1 Y2 Z3',
      'G53 G0 Z-1',
      'G0 X5',
      'G0 Z4',
      'G1 Z0 F100',
    ])
    expect(g53[3]!.start).toEqual([1, 2, undefined])
    expect(g53[5]!.start).toEqual([5, 2, 4])
  })
})

describe('resume points and findings', () => {
  const pointsOf = (path: string) => resumePoints(scanProgram(fileProgram(path).lines))

  it('a file: one operation start per tool and operation comment, labelled', () => {
    expect(pointsOf(SAMPLES[0]!)).toEqual([
      {
        line: expect.any(Number),
        kind: 'operation',
        label: expect.stringMatching(/^Pocket1 · tool 1: /),
      },
      { line: expect.any(Number), kind: 'operation', label: expect.stringMatching(/tool 2: /) },
    ])
    const estlcam = pointsOf(SAMPLES[1]!)
    expect(estlcam.map((p) => p.kind)).toEqual(['operation', 'operation'])
    expect(estlcam[1]!.label).toBe('tool 2: V-bit 90 deg')
    expect(pointsOf(SAMPLES[2]!)).toHaveLength(1)
  })

  it('a profile with ramps: every depth lap is a pass start, the second tool an operation start', () => {
    const lines = fileProgram(GOLDEN.profile).lines
    const points = pointsOf(GOLDEN.profile)
    expect(points.filter((p) => p.kind === 'operation').map((p) => p.label)).toEqual([
      expect.stringMatching(/^Profile 1 - roughing · tool 1: /),
      expect.stringMatching(/ · tool 2: /),
    ])
    expect(points.filter((p) => p.kind === 'pass').length).toBeGreaterThan(5)
    // every point is a feed move right after a rapid, never inside the ramp that follows it
    const scan = scanProgram(lines)
    for (const p of points) {
      expect(scan[p.line - 1]!.motion).toBe('feed')
      expect(resumeFindings(scan, p.line).filter((f) => f.rule === 'ramp')).toEqual([])
    }
  })

  it('pockets, a helical entry and tool changes (DFYOM goldens), with the plan operation lines', () => {
    for (const path of [GOLDEN.pocket, GOLDEN.helix, GOLDEN.tools, GOLDEN.inch])
      expect(pointsOf(path).length, path).toBeGreaterThan(1)
    const tools = scanProgram(fileProgram(GOLDEN.tools).lines)
    const ops = tools.filter((l) => /^op-/.test(l.comment ?? '')).map((l) => l.line)
    const points = resumePoints(tools, { operationStarts: ops })
    expect(points.filter((p) => p.kind === 'operation').map((p) => p.label)).toEqual(
      tools.filter((l) => ops.includes(l.line)).map((l) => l.comment),
    )
  })

  it('finds helices in the samples and goldens, in-material starts, tool changes and G91', () => {
    const helix = scanProgram(fileProgram(GOLDEN.helix).lines)
    // the first level's helix (the later levels stay down, DF241: no plunge before their helix)
    const inside = helix.find((l) => l.arc && l.start[2] !== l.end[2])!
    const f = resumeFindings(helix, inside.line + 1)
    const ramp = f.find((x) => x.rule === 'ramp')
    expect(ramp).toMatchObject({ rule: 'ramp', helix: true })
    // the entry starts with its plunge, a resume point
    const from = ramp?.rule === 'ramp' ? ramp.from : 0
    expect(resumePoints(helix).map((p) => p.line)).toContain(from)
    expect(f).toContainEqual(expect.objectContaining({ rule: 'inMaterial' }))
    expect(f).toContainEqual(expect.objectContaining({ rule: 'toolChange', n: 1 }))
    // a straight ramp in the profile is a ramp, not a helix... unless it has an arc
    const profile = scanProgram(fileProgram(GOLDEN.profile).lines)
    // the first level's entry: the later levels stay down (DF699), a file has no point there
    const lap = resumePoints(profile)[0]!.line
    expect(resumeFindings(profile, lap + 2).find((x) => x.rule === 'ramp')).toMatchObject({
      from: lap,
    })
    const inc = scanProgram(['G21 G90', 'G0 X0 Y0 Z5', 'G91', 'G1 X1 F100'])
    expect(resumeFindings(inc, 4)).toContainEqual({ rule: 'incremental' })
  })

  it('suggests the latest point at or before the lower bound; the operation start as safest', () => {
    const points: ResumePoint[] = [
      { line: 10, kind: 'operation', label: 'A' },
      { line: 40, kind: 'pass' },
      { line: 80, kind: 'pass' },
      { line: 120, kind: 'operation', label: 'B' },
      { line: 150, kind: 'pass' },
    ]
    expect(suggestResume(points, { executing: 100, acknowledged: 130 })).toEqual({
      suggestion: points[2],
      safest: points[0],
    })
    expect(suggestResume(points, { executing: 80, acknowledged: 90 })?.suggestion).toBe(points[2])
    // no estimate: the acknowledged lines minus a full planner
    expect(suggestResume(points, { executing: 0, acknowledged: 136 })?.suggestion).toBe(points[3])
    expect(suggestResume(points, { executing: 0, acknowledged: 135 })?.suggestion).toBe(points[2])
    // before the first point: the first; waiting at a tool change: the point after it
    expect(suggestResume(points, { executing: 3, acknowledged: 5 })?.suggestion).toBe(points[0])
    expect(
      suggestResume(points, { executing: 100, acknowledged: 110, waitingAt: 115 })?.suggestion,
    ).toBe(points[3])
    expect(suggestResume([], { executing: 1, acknowledged: 1 })).toBeUndefined()
  })
})

describe('resume points by role (DF225 U3)', () => {
  const scan = scanProgram(testPart.lines, testPart)
  const byRole = resumePoints(scan).map((p) => p.line)
  const byMotion = resumePoints(scanProgram(testPart.lines)).map((p) => p.line)
  const travels = (line: number) => {
    const r = scan[line - 1]?.role
    return r === undefined || (r !== 'drill' && ROLE_CLASS[r] === 'nonCutting')
  }
  /** The moving line before `line` (1-based). */
  const movingBefore = (line: number) =>
    scan.slice(0, line - 1).findLast((l) => l.motion !== 'none')?.line ?? 0
  /** The starts of levels that stay down (DF699 CM4, below): no travel before them. */
  const stayDown = byRole.filter((l) => !travels(l) && !travels(movingBefore(l)))
  const afterTravel = byRole.filter((l) => !stayDown.includes(l))

  it('every pass start is the first approach before an entry, else the entry right after travel', () => {
    expect(afterTravel.length).toBeGreaterThan(3)
    for (const line of afterTravel) {
      const role = scan[line - 1]!.role
      if (role === 'approach') {
        // the first approach of its travel: the moving line before it travels and is no approach
        expect(scan[movingBefore(line) - 1]!.role, `line ${line}`).not.toBe('approach')
        expect(travels(movingBefore(line)), `line ${line}`).toBe(true)
      } else {
        // no approach in the travel before: the entry itself, never inside a ramp, lead-in or link
        expect(travels(line), `line ${line}`).toBe(false)
        expect(travels(movingBefore(line)), `line ${line}`).toBe(true)
      }
      expect(
        resumeFindings(scan, line).filter((f) => f.rule === 'ramp'),
        `line ${line}`,
      ).toEqual([])
    }
  })

  it('moves a point only to the rapid approach before it (an operation start, a drill hole)', () => {
    // the same passes as the heuristics, each at or before its heuristic line in the same travel
    expect(afterTravel).toHaveLength(byMotion.length)
    const moved = afterTravel.filter((line, i) => line !== byMotion[i])
    afterTravel.forEach((line, i) => {
      const h = byMotion[i]!
      expect(line).toBeLessThanOrEqual(h)
      for (let k = line; k < h; k++)
        if (scan[k - 1]!.motion !== 'none') expect(travels(k), `${line}…${h}`).toBe(true)
    })
    expect(moved.length).toBeGreaterThan(0)
    for (const line of moved) {
      expect(scan[line - 1]).toMatchObject({ role: 'approach', motion: 'rapid' })
      // the lead-in rapids straight down to the approach's start (no plunge): the program's own
      // approach, planned by the travel pass, descends from there
      const leadIn = expectOk(resumeProgram(testPart, line, OPTS_FILE)).leadIn
      expect(
        leadIn.filter((l) => /^G1\b/.test(l)),
        `line ${line}`,
      ).toEqual([])
    }
    // a file of the same text keeps the heuristics
    expect(byMotion).toContain(byRole.find((l) => !byMotion.includes(l))! + 1)
  })

  it('a level that stays down: its ramp or plunge, or the first link to it, is a pass start (CM4)', () => {
    const C = roleCode('cut')
    const program = (...moves: [string, number][]) =>
      scanProgram(['G21 G90', 'G0 X0 Y0 Z5', ...moves.map(([l]) => l)], {
        lineRoles: Uint8Array.from([NO_ROLE, roleCode('traverse'), ...moves.map(([, r]) => r)]),
      })
    const head: [string, number][] = [
      ['G1 Z-1 F100', roleCode('plunge')],
      ['G1 X10', C],
    ]
    const lines = (scan: ReturnType<typeof program>) => resumePoints(scan).map((p) => p.line)
    // where the tool stands: a ramp of two lines, and a plunge
    const ramp = program(
      ...head,
      ['G1 X20 Z-1.5', roleCode('ramp')],
      ['G1 X30 Z-2', roleCode('ramp')],
      ['G1 X10', C],
      ['G1 Z-3', roleCode('plunge')],
      ['G1 X0', C],
    )
    expect(lines(ramp)).toEqual([3, 5, 8])
    expect(resumeFindings(ramp, 6)).toContainEqual({ rule: 'ramp', helix: false, from: 5 })
    expect(resumeFindings(ramp, 5).filter((f) => f.rule === 'ramp')).toEqual([])
    // over two links at the level above: the first of them, also as the ramp finding's start
    const linked = program(
      ...head,
      ['G1 Y5', roleCode('link')],
      ['G1 Y6', roleCode('link')],
      ['G1 X20 Z-1.5', roleCode('ramp')],
      ['G1 X30 Z-2', roleCode('ramp')],
    )
    expect(lines(linked)).toEqual([3, 5])
    expect(resumeFindings(linked, 8)).toContainEqual({ rule: 'ramp', helix: false, from: 5 })
    // a link inside a level is none
    expect(lines(program(...head, ['G1 Y5', roleCode('link')], ['G1 X0', C]))).toEqual([3])
    // a ramp that goes on after a tab: flat on the tab, then the drop from it
    const tab = program(
      ['G1 Z-1 F100', roleCode('plunge')],
      ['G1 X10 Z-2', roleCode('ramp')],
      ['G1 X14', C],
      ['G1 Z-2.2', C],
      ['G1 X20 Z-3', roleCode('ramp')],
    )
    expect(lines(tab)).toEqual([3])
    // a link that changes Z is not at the level above
    expect(
      lines(program(...head, ['G1 Y5 Z-0.5', roleCode('link')], ['G1 X0 Z-2', roleCode('ramp')])),
    ).toEqual([3])
  })

  it('a fed approach after a fed retract: a pass start by role, no ramp finding; a ramp still is one', () => {
    const lines = [
      'G21 G90',
      'G0 X0 Y0 Z5',
      'G1 Z-1 F100',
      'G1 X10',
      'G1 Z1',
      'G1 Z-2',
      'G1 X20 Z-3',
      'G1 X25 Z-4',
      'G1 X30',
    ]
    const roles = [
      NO_ROLE,
      roleCode('traverse'),
      roleCode('plunge'),
      roleCode('cut'),
      roleCode('retract'),
      roleCode('approach'),
      roleCode('ramp'),
      roleCode('ramp'),
      roleCode('cut'),
    ]
    const withRoles = scanProgram(lines, { lineRoles: Uint8Array.from(roles) })
    const plain = scanProgram(lines)
    expect(resumePoints(withRoles).map((p) => p.line)).toEqual([3, 6])
    expect(resumePoints(plain).map((p) => p.line)).toEqual([3])
    // the heuristics see the fed retract and approach as one Z run; the roles do not
    expect(resumeFindings(plain, 6)).toContainEqual({ rule: 'ramp', helix: false, from: 5 })
    expect(resumeFindings(withRoles, 6).filter((f) => f.rule === 'ramp')).toEqual([])
    // inside the ramp: resume at its pass start, the approach
    expect(resumeFindings(withRoles, 8)).toContainEqual({ rule: 'ramp', helix: false, from: 6 })
    // a map that does not fit the lines is not read
    expect(scanProgram(lines, { lineRoles: new Uint8Array(3) })).toEqual(plain)
  })

  it('a program resumed at a line keeps its line map, shifted; the lead-in has no roles', () => {
    for (const line of byRole) {
      const r = expectOk(resumeProgram(testPart, line, OPTS_FILE))
      const p = r.program
      const n = r.leadIn.length
      expect(p.lineRoles).toHaveLength(p.lines.length)
      expect(p.lineOps).toHaveLength(p.lines.length)
      expect([...p.lineRoles!.subarray(0, n)].every((c) => c === NO_ROLE)).toBe(true)
      expect([...p.lineOps!.subarray(0, n)].every((o) => o === -1)).toBe(true)
      expect([...p.lineRoles!.subarray(n)]).toEqual([
        ...testPart.lineRoles!.subarray(r.fromLine - 1),
      ])
      expect([...p.lineOps!.subarray(n)]).toEqual([...testPart.lineOps!.subarray(r.fromLine - 1)])
      // the map's tool changes are the text's: the lead-in's tool wait, then the remainder's
      const resumed = scanProgram(p.lines, p)
      const text = scanProgram(p.lines)
      expect(resumed.map((l) => [l.toolChange, l.tool])).toEqual(
        text.map((l) => [l.toolChange, l.tool]),
      )
      expect(p.toolChanges?.[0]).toMatchObject({ pauses: true })
      // the remainder's roles as in the program
      expect(roleOfCode(p.lineRoles![n] ?? NO_ROLE)).toBe(scan[r.fromLine - 1]!.role)
    }
    // a file has no map, and gets none
    const file = expectOk(
      resumeProgram({ lines: testPart.lines, sections: [] }, byRole[1]!, OPTS_FILE),
    )
    expect(file.program).not.toHaveProperty('lineRoles')
    expect(file.program).not.toHaveProperty('toolChanges')
  })
})

/**
 * Hardening DF699 CM4: pockets stay down between levels since DF241 (no approach, so no pass start
 * by travel). Every level is a resume point, and the re-entry there meets only what the program
 * itself had cut by that line (a heightmap cut line by line, arcs as the parser's chords).
 */
describe('levels that stay down (DF699 CM4)', () => {
  const D6 = endMill(6)
  const STOCK = { length: 70, width: 60, thickness: 12 }
  const port = nodeRegion2d()
  const CUT = { ...cutting(D6), stepdown: 1.5 }
  const strategy = (entry: 'helix' | 'ramp' | 'plunge') => ({
    entry,
    helixDiameter: 4.8,
    rampAngle: 3,
    finishAllowance: 0.2,
    finishStepdown: 6,
    direction: 'climb' as const,
  })
  const rectangle = (entry: 'helix' | 'ramp' | 'plunge') =>
    generatePocket({
      ...pocketInput(
        STOCK,
        {
          kind: 'pocket',
          id: 'p',
          shape: {
            center: [35, 30],
            contour: { kind: 'rectangle', length: 40, width: 30, cornerRadius: 4 },
          },
          onZ: 0,
          depth: 6,
          floorRadius: 0,
        },
        D6,
      ),
      cutting: CUT,
      strategy: strategy(entry),
    })
  const region = (loops: Loop[]) =>
    generateRegionPocket(
      {
        planOperationId: 'op-region',
        tool: D6,
        cutting: CUT,
        heights: HEIGHTS,
        stock: STOCK,
        operation: { region: port.normalise(loops).unwrap(), onZ: 0, depth: 6 },
        strategy: strategy('helix'),
        maxFeedRate: RATES,
      },
      port,
    )
  const profile = (slotWidth: number, entry: 'ramp' | 'plunge') =>
    generateRegionProfile(
      {
        planOperationId: 'op-profile',
        tool: D6,
        cutting: CUT,
        heights: HEIGHTS,
        stock: STOCK,
        operation: {
          chain: rect(15, 15, 40, 30, 5),
          closed: true,
          side: 'outside',
          slotWidth,
          onZ: 0,
          depth: 6,
          through: false,
          tabs: { positions: [], width: 6, thickness: 2 },
        },
        strategy: {
          entry,
          rampAngle: 3,
          breakthrough: 0,
          finishAllowance: 0,
          direction: 'climb',
          leadRadius: 3,
        },
        maxFeedRate: RATES,
      },
      port,
    )
  const programs = {
    'profile, one ring, ramp': () => profile(6, 'ramp'),
    'profile, one ring, plunge': () => profile(6, 'plunge'),
    'profile, several rings': () => profile(12, 'ramp'),
    'rectangle, helix': () => rectangle('helix'),
    'rectangle, ramp': () => rectangle('ramp'),
    'rectangle, plunge': () => rectangle('plunge'),
    'region with an island': () => region([rect(10, 10, 50, 40, 4), hole(circle(35, 30, 5))]),
  }

  it.each(Object.entries(programs))('%s: each level, entered in cleared material', (_, make) => {
    const tp = make().unwrap()
    const program = mapped(expectOk(exportProgram(exportInput([operation(tp, D6)], machine), OPTS)))
    const scan = scanProgram(program.lines, program)
    const points = resumePoints(scan).map((p) => p.line)
    const levels = cuttingLevels(tp, 'rough')
    expect(levels).toHaveLength(4)
    const at = (line: number) => scan[line - 1]!
    const down = points.filter((l) => !['approach', 'traverse'].includes(at(l).role!))
    // the levels below the first each start at one, from the level above
    for (const z of levels.slice(0, -1))
      expect(
        points.some((l) => at(l).start[2] !== undefined && Math.abs(at(l).start[2]! - z) < 1e-6),
        `the level under ${z}`,
      ).toBe(true)
    expect(down.length).toBeGreaterThan(0)

    // cut line by line; at each point the lead-in's whole way down must be clear
    const hm = new Heightmap(STOCK.length, STOCK.width, 0.1)
    let state = initialModal()
    let pos: V3 | undefined
    program.lines.forEach((raw, i) => {
      if (points.includes(i + 1)) {
        const start = at(i + 1).start as V3
        expect(hm.probe(D6, start), `line ${i + 1}`).toBeLessThan(1e-3)
      }
      const step = stepModal(state, raw, 0.002)
      state = step.state
      if (/G53/.test(raw) || step.parsed?.isOk() !== true) return
      for (const a of step.parsed.unwrap().actions) {
        if (a.kind !== 'move') continue
        const from = pos ?? a.target
        const n = Math.max(1, Math.ceil(Math.hypot(...a.target.map((v, k) => v - from[k]!)) / 0.1))
        if (!a.rapid)
          for (let k = 0; k <= n; k++)
            hm.stamp(
              D6,
              [0, 1, 2].map((x) => from[x]! + ((a.target[x]! - from[x]!) * k) / n) as never,
            )
        pos = a.target
      }
    })
  })

  it('moves as the full program from each of them on', { timeout: 120_000 }, async () => {
    for (const [name, make] of Object.entries(programs)) {
      const tp = make().unwrap()
      const program = mapped(
        expectOk(exportProgram(exportInput([operation(tp, D6)], machine), OPTS)),
      )
      const points = resumePoints(scanProgram(program.lines, program)).map((p) => p.line)
      await equivalence(program, points, name)
    }
  })
})

describe('the lead-in', () => {
  it('retracts, waits at the tool, restates the modes, spins up, goes above the start, plunges', () => {
    const program = fileProgram(GOLDEN.profile)
    const lap = resumePoints(scanProgram(program.lines))[0]!.line
    const r = expectOk(resumeProgram(program, lap, { ...OPTS_FILE, spinUpSeconds: 3 }))
    expect(r.leadIn).toEqual([
      `(Resume at line ${lap}: lead-in)`,
      'G90 G94 G17 G21',
      'G54',
      'M5',
      'M9',
      'G53 G0 Z-1',
      // DF945: the marker's description carries the stickout into the lead-in
      '(DFYOM TOOL CHANGE 1: Flat 6, 6 mm flat, stickout 26 mm)',
      'M0 ;Check T1 Flat 6, 6 mm flat, stickout 26 mm, then zero Z',
      'G90 G94 G17 G21',
      'G54',
      'G53 G0 Z-1',
      'M3 S18000',
      'G4 P3',
      'G0 X30 Y3',
      'G0 Z2',
      // no F: the entry's line states its own feed
    ])
    expect(r.program.lines.slice(r.leadIn.length)).toEqual(program.lines.slice(lap - 1))
    expect(r.offset).toBe(r.leadIn.length - lap + 1)
    expect(r.program.sections[0]).toEqual({ fromLine: 1, label: 'Lead-in' })
    expect(r.program.sections[1]).toEqual({
      fromLine: r.leadIn.length + 1,
      label: program.sections[0]!.label,
    })
    expect(r.program.sections[2]?.fromLine).toBe(program.sections[1]!.fromLine + r.offset)
  })

  it('waits at the tool-change position: its Z and, when set, its X Y (DF169)', () => {
    const program = fileProgram(GOLDEN.profile)
    const lap = resumePoints(scanProgram(program.lines))[0]!.line
    const r = expectOk(
      resumeProgram(program, lap, { ...OPTS_FILE, topZ: -5, toolChangeXY: [-400, -790] }),
    )
    expect(r.leadIn.slice(4, 8)).toEqual([
      'M9',
      'G53 G0 Z-5',
      'G53 G0 X-400 Y-790',
      expect.stringMatching(/^\(DFYOM TOOL CHANGE 1: /),
    ])
    // after the wait: the tool-change height again, then above the start point in the WCS
    const k = r.leadIn.findIndex((l) => l.startsWith('M0 ;'))
    expect(r.leadIn.slice(k + 3, k + 4)).toEqual(['G53 G0 Z-5'])
    expect(r.leadIn).toContain('G0 X30 Y3')
  })

  describe('names the surface its tool is zeroed on (DF718)', () => {
    const ref = (label: string, level: number, at: readonly [number, number]) => ({
      zRef: { label, level, at, top: level === 0 },
    })
    /** Tool 1 on the top, tool 2 on a floor, tool 1 on the top again, tool 3 on another floor. */
    const floors = (m = machine) => {
      const ops = testPartExport(m).operations
      const [a, b, c] = [...new Map(ops.map((o) => [o.tool.name, o])).values()]
      const input = exportInput(
        [
          { ...a!, ...ref('the top face', 0, [10, 10]) },
          { ...b!, ...ref('Facing 1 floor', -0.5, [20, 15]) },
          { ...a!, ...ref('the top face', 0, [10, 10]) },
          { ...c!, ...ref('Pocket 2 floor', -3, [40, 30]) },
        ],
        m,
      )
      return mapped(expectOk(exportProgram(input, OPTS)))
    }
    /** A start at a pass of each tool run, in order. */
    const starts = (program: SenderProgram) => {
      const points = resumePoints(scanProgram(program.lines, program)).map((p) => p.line)
      const markers = program.toolChanges!.map((c) => c.line)
      return markers.map((m, i) =>
        points.filter((p) => p > m && p < (markers[i + 1] ?? Infinity)).at(-1),
      )
    }
    const named = (lines: readonly string[]) =>
      lines.filter((l) => /^\((Z0 for tool|Touch off Z)/.test(l))

    it('the lines of the tool run the start is in, right before its tool wait', () => {
      const program = floors()
      const [top, floor, again, deep] = starts(program)
      const leadIn = (line: number) => expectOk(resumeProgram(program, line, OPTS_FILE)).leadIn
      const at = leadIn(floor!)
      expect(at.slice(5, 8)).toEqual([
        'G53 G0 Z-1',
        '(Z0 for tool 2: Facing 1 floor, 0.50 below the stock top)',
        '(Touch off Z here, X20 Y15: set Z0 on that surface)',
      ])
      expect(at[8]).toMatch(/^\(DFYOM TOOL CHANGE 2: /)
      expect(named(leadIn(deep!))).toEqual([
        '(Z0 for tool 3: Pocket 2 floor, 3.00 below the stock top)',
        '(Touch off Z here, X40 Y30: set Z0 on that surface)',
      ])
      // on the stock top nothing is said, also after a run on a floor
      expect(named(leadIn(top!))).toEqual([])
      expect(named(leadIn(again!))).toEqual([])
      // the program after it is unchanged (its first line has its motion word restated)
      const r = expectOk(resumeProgram(program, floor!, OPTS_FILE))
      expect(r.program.lines.slice(r.leadIn.length + 1)).toEqual(program.lines.slice(floor!))
    })

    it('the stock-top spot too when the machine changes tools away from it (DF169)', () => {
      const program = floors(
        testMachine({ toolChange: { z: len('-2'), x: len('-400'), y: len('-700') } }),
      )
      const again = starts(program)[2]!
      const r = expectOk(
        resumeProgram(program, again, { ...OPTS_FILE, topZ: -2, toolChangeXY: [-400, -700] }),
      )
      expect(named(r.leadIn)).toEqual(['(Touch off Z here, X10 Y10: set Z0 on the stock top)'])
    })

    it.each(['mm', 'in'] as const)('so the run waits with it (%s)', async (units) => {
      const program = floors(testMachine({ programUnits: units }))
      const r = expectOk(resumeProgram(program, starts(program)[1]!, OPTS_FILE))
      const emu = expectOk(GrblEmulator.create({ settings: machineSettings(machine) }))
      const rig = await connected(emu)
      expectOk(await drive(rig.clock, rig.sender.command('$H')))
      void start(rig, r.program.lines)
      expect(await until(rig.clock, () => rig.sender.phase === 'toolChange')).toBe(true)
      const tc = rig.phases.at(-1)!.toolChange!
      expect(tc).toMatchObject({ n: 2, surface: expect.stringMatching(/^Facing 1 floor, /) })
      expect(tc.level).toBeCloseTo(-0.5, 2)
      expect(tc.at?.[0]).toBeCloseTo(20, 2)
      expect(tc.at?.[1]).toBeCloseTo(15, 2)
    })
  })

  it('in material: approach at the rapid height, plunge at the plunge feed; the motion word restated', () => {
    const lines = [
      'G21 G90',
      'M3 S10000',
      'G0 Z5',
      'G0 X0 Y0',
      'G1 Z-2 F300',
      'G2 X10 Y0 I5 J0 F1000',
      'X0 Y0 I-5 J0',
    ]
    const r = expectOk(resumeProgram({ lines, sections: [] }, 7, OPTS_FILE))
    expect(r.leadIn.slice(-4)).toEqual(['G0 X10 Y0', 'G0 Z5', 'G1 Z-2 F300', 'F1000'])
    expect(r.program.lines.at(-1)).toBe('G2 X0 Y0 I-5 J0')
    expect(r.findings).toContainEqual({ rule: 'inMaterial', z: -2 })
    expect(r.leadIn).toContain('G4 P5')
    // inch, incremental, coolant, a hand-switched spindle
    const inch = ['G20 G90', 'M8', 'M4 S9000', 'G0 X1 Y1 Z0.2', 'G91', 'G1 Z-0.3 F10', 'X1']
    const ri = expectOk(
      resumeProgram({ lines: inch, sections: [] }, 7, { ...OPTS_FILE, spindleControl: 'manual' }),
    )
    expect(ri.leadIn.slice(1, 6)).toEqual(['G90 G94 G17 G20', 'G54', 'M5', 'M9', 'G53 G0 Z-0.0394'])
    expect(ri.leadIn.slice(11)).toEqual([
      'M8',
      'M4 S9000',
      '(Set spindle to 9000 rpm)',
      'M0 ;Set spindle to 9000 rpm',
      'G0 X1 Y1',
      'G0 Z0.2',
      // the last Z-only feed down before the line
      'G1 Z-0.1 F10',
      'G91 F10',
    ])
    expect(ri.program.lines.at(-1)).toBe('G1 X1')
  })

  it('passes over a tool-change marker; refuses a line outside the program or without a start point', () => {
    const program = fileProgram(SAMPLES[0]!)
    const marker = program.lines.findIndex((l) => l.startsWith('(DFYOM TOOL CHANGE 2')) + 1
    const r = expectOk(resumeProgram(program, marker, OPTS_FILE))
    expect(r.fromLine).toBe(marker + 2)
    expect(r.program.lines.filter((l) => l.startsWith('(DFYOM TOOL CHANGE'))).toHaveLength(1)
    expect(
      expectErrCode(resumeProgram(program, 0, OPTS_FILE), 'input.malformed').issues[0]?.rule,
    ).toBe('range')
    expect(
      expectErrCode(resumeProgram(program, program.lines.length + 1, OPTS_FILE), 'input.malformed')
        .issues[0]?.rule,
    ).toBe('range')
    expect(
      expectErrCode(resumeProgram(program, 2, OPTS_FILE), 'input.malformed').issues[0]?.rule,
    ).toBe('noStartPoint')
  })

  it('"Stop after" (DF226 RO5): the operation\'s lines, then the lead-out; the line map cut there', () => {
    const points = resumePoints(scanProgram(testPart.lines, testPart))
    const starts = points.filter((p) => p.kind === 'operation')
    expect(starts.length).toBeGreaterThan(1)
    const at = starts[0]!.line
    const until = operationEndAt(testPart.lines, testPart, at)!
    expect(until).toBeLessThan(starts[1]!.line)
    const r = expectOk(resumeProgram(testPart, at, { ...OPTS_FILE, until }))
    const p = r.program
    expect(r.until).toBe(until)
    // lead-in, the lines up to the operation's last, the lead-out: Z up first, then spindle off
    const top = `G53 G0 Z${machineTopZ(envelope)}`
    expect(r.leadOut).toEqual([`(Stop after line ${until}: lead-out)`, top, 'M5', 'M9', 'M30'])
    expect(p.lines).toEqual([...r.leadIn, ...p.lines.slice(r.leadIn.length, -5), ...r.leadOut])
    expect(p.lines.length).toBe(r.leadIn.length + (until - r.fromLine + 1) + r.leadOut.length)
    expect(p.lines[r.leadIn.length + until - r.fromLine]).toBe(testPart.lines[until - 1])
    // the map: the lead-out has no roles and no operation; no later tool change
    expect(p.lineOps).toHaveLength(p.lines.length)
    expect(p.lineRoles).toHaveLength(p.lines.length)
    expect([...p.lineOps!.subarray(-5)].every((o) => o === -1)).toBe(true)
    expect(new Set([...p.lineOps!].filter((o) => o >= 0)).size).toBe(1)
    expect(p.toolChanges!.every((c) => c.line <= r.leadIn.length)).toBe(true)
    expect(p.sections.at(-1)).toEqual({ fromLine: p.lines.length - 4, label: 'Lead-out' })
    // a hand-switched spindle: a pause to switch it off; inch programs in inches
    const manual = expectOk(
      resumeProgram(testPart, at, { ...OPTS_FILE, until, spindleControl: 'manual' }),
    )
    expect(manual.leadOut.slice(2)).toEqual([
      'M5',
      'M9',
      '(Stop the spindle)',
      'M0 ;Stop the spindle',
      'M30',
    ])
    const inch = fileProgram(GOLDEN.inch)
    const inchAt = resumePoints(scanProgram(inch.lines)).find((x) => x.kind === 'pass')!.line
    const inchEnd = operationEndAt(inch.lines, null, inchAt)!
    const inched = expectOk(resumeProgram(inch, inchAt, { ...OPTS_FILE, until: inchEnd }))
    expect(inched.leadOut[1]).toBe(
      `G53 G0 Z${(machineTopZ(envelope) / 25.4).toFixed(4).replace(/\.?0+$/, '')}`,
    )
    // the lead-out's lines map back to the operation's last line
    const back = { fromLine: r.fromLine, leadIn: r.leadIn.length, until }
    expect(originalLine(p.lines.length, back)).toBe(until)
    expect(originalLine(p.lines.length - 5, back)).toBe(until)
    // a last line before the start runs the start line alone; not a line: refused
    expect(expectOk(resumeProgram(testPart, at, { ...OPTS_FILE, until: 1 })).until).toBe(r.fromLine)
    expect(
      expectErrCode(resumeProgram(testPart, at, { ...OPTS_FILE, until: 2.5 }), 'input.malformed')
        .issues[0]?.rule,
    ).toBe('range')
    // after the last operation there is no operation end
    expect(operationEndAt(testPart.lines, testPart, testPart.lines.length)).toBeUndefined()
  })

  it('a stopped operation resumes at the point at or before its stop line, inside it (DF226 RO5)', () => {
    const points: ResumePoint[] = [
      { line: 10, kind: 'operation' },
      { line: 20, kind: 'pass' },
      { line: 40, kind: 'operation' },
      { line: 50, kind: 'pass' },
    ]
    expect(stopResumePoint(points, { stopLine: 25, first: 9, last: 39 })?.line).toBe(20)
    expect(stopResumePoint(points, { stopLine: 20, first: 9, last: 39 })?.line).toBe(20)
    // stopped on the way to its first pass: the operation's start, not the one before
    expect(stopResumePoint(points, { stopLine: 38, first: 38, last: 60 })?.line).toBe(40)
    // without its lines: any point at or before
    expect(stopResumePoint(points, { stopLine: 45 })?.line).toBe(40)
    expect(stopResumePoint(points, {})).toBeUndefined()
    expect(stopResumePoint(points, { stopLine: 5, first: 1, last: 8 })).toBeUndefined()
  })

  it('hashes the program as main does (SHA-256 of the lines joined with LF)', async () => {
    expect(await programHash(['G0 X1', 'M30'])).toBe(
      '0bf27cdc50945d54a6d4b389ba7a9b9455017ec98257d6e36f77f8ea06760a09',
    )
    // known vector: sha256("abc")
    expect(await programHash(['abc'])).toBe(
      'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
    )
  })
})

// ── on the virtual machine ──────────────────────────────────────────────────────────────

const WORK_ZERO: V3 = [-400, -400, -60]
const near = (a: number, b: number, tol = 0.002) => Math.abs(a - b) <= tol

/**
 * Homes, sets G54, streams `lines` continuing at once at every wait; expects no error, no alarm,
 * Idle at the end. Answers the work position at the end of each executed motion line of the
 * program, by 1-based line (trace lines matched to program lines in order).
 */
async function streamEnds(lines: readonly string[]): Promise<Map<number, V3>> {
  const emu = expectOk(GrblEmulator.create({ settings: machineSettings(machine) }))
  const r = await connected(emu)
  const { sender, clock } = r
  expectOk(await drive(clock, sender.command('$H')))
  expectOk(
    await drive(
      clock,
      sender.command(`G10 L2 P1 X${WORK_ZERO[0]} Y${WORK_ZERO[1]} Z${WORK_ZERO[2]}`),
    ),
  )
  let finished = false
  let error: string | undefined
  void start(r, lines).then((res) => {
    finished = true
    if (res.isErr()) error = res.unwrapErr().message
  })
  for (;;) {
    expect(
      await until(
        clock,
        () => finished || sender.phase === 'toolChange' || sender.phase === 'programPause',
        HOUR,
      ),
    ).toBe(true)
    if (finished) break
    expectOk(sender.continueProgram())
  }
  expect(error).toBeUndefined()
  expect(r.io.received.filter((l) => /^(error|ALARM)/.test(l))).toEqual([])
  expect(emu.status().state).toBe('Idle')
  const scan = scanProgram(lines)
  const { lines: trace, samples } = emu.trace
  const out = new Map<number, V3>()
  let k = 0
  for (const t of trace) {
    // not a program line ($H, G10, …): skipped
    const at = lines.indexOf(t.text, k)
    if (at < 0) continue
    k = at
    const end = t.endedAt
    if (end !== undefined && scan[k]!.motion !== 'none') {
      const s = [...samples].reverse().find((x) => x.t <= end)
      if (s !== undefined)
        out.set(k + 1, [
          s.mpos[0] - WORK_ZERO[0],
          s.mpos[1] - WORK_ZERO[1],
          s.mpos[2] - WORK_ZERO[2],
        ])
    }
    k++
  }
  return out
}

/** Resumes `program` at each of `points` and compares every motion line's end with the full run. */
async function equivalence(program: SenderProgram, points: readonly number[], name: string) {
  const full = await streamEnds(program.lines)
  for (const line of points) {
    const r = expectOk(resumeProgram(program, line, OPTS_FILE))
    const got = await streamEnds(r.program.lines)
    const want = [...full].filter(([l]) => l >= r.fromLine)
    const resumed = [...got].filter(([l]) => l > r.leadIn.length)
    expect(want.length, `${name} at ${line}`).toBeGreaterThan(0)
    expect(
      resumed.map(([l]) => l - r.offset),
      `${name} at ${line}`,
    ).toEqual(want.map(([l]) => l))
    resumed.forEach(([, p], i) => {
      const q = want[i]![1]
      expect(
        near(p[0], q[0]) && near(p[1], q[1]) && near(p[2], q[2]),
        `${name} at ${line}, ${i}`,
      ).toBe(true)
    })
  }
}

describe('resumed on the virtual machine', () => {
  it(
    'every resume point of the DF93 samples and the goldens moves as the full program',
    { timeout: 120_000 },
    async () => {
      for (const path of [...SAMPLES, GOLDEN.pocket, GOLDEN.profile, GOLDEN.helix, GOLDEN.tools]) {
        const program = fileProgram(path)
        const points = resumePoints(scanProgram(program.lines)).map((p) => p.line)
        await equivalence(program, points, path)
      }
    },
  )

  it(
    'every resume point of the test part moves as the full program',
    { timeout: 120_000 },
    async () => {
      const e = expectOk(exportProgram(testPartExport(machine), OPTS))
      const program: SenderProgram = { lines: e.lines, sections: [] }
      const scan = scanProgram(e.lines)
      const points = resumePoints(scan).map((p) => p.line)
      expect(points.length).toBeGreaterThan(3)
      await equivalence(program, points, 'test part')
    },
  )

  it(
    'every resume point by role of the test part moves as the full program (DF225 U3)',
    { timeout: 120_000 },
    async () => {
      const points = resumePoints(scanProgram(testPart.lines, testPart)).map((p) => p.line)
      expect(points.length).toBeGreaterThan(3)
      await equivalence(testPart, points, 'test part by role')
    },
  )

  it(
    '"Stop after" moves as the full program up to the operation\'s end, then rises to the top (DF226 RO5)',
    { timeout: 120_000 },
    async () => {
      const full = await streamEnds(testPart.lines)
      const points = resumePoints(scanProgram(testPart.lines, testPart))
      for (const p of points.slice(0, 4)) {
        const until = operationEndAt(testPart.lines, testPart, p.line)!
        const r = expectOk(resumeProgram(testPart, p.line, { ...OPTS_FILE, until }))
        const got = await streamEnds(r.program.lines)
        const want = [...full].filter(([l]) => l >= r.fromLine && l <= until)
        const kept = [...got].filter(
          ([l]) => l > r.leadIn.length && l <= r.program.lines.length - r.leadOut.length,
        )
        expect(kept.map(([l]) => l - r.offset)).toEqual(want.map(([l]) => l))
        kept.forEach(([, a], i) => {
          const b = want[i]![1]
          expect(near(a[0], b[0]) && near(a[1], b[1]) && near(a[2], b[2])).toBe(true)
        })
        // the lead-out's rise is the last move: straight up at the operation's last X Y
        const last = [...got].at(-1)!
        expect(last[0]).toBe(r.program.lines.length - 3)
        expect(near(last[1][2], machineTopZ(envelope) - WORK_ZERO[2])).toBe(true)
        const end = want.at(-1)![1]
        expect(near(last[1][0], end[0]) && near(last[1][1], end[1])).toBe(true)
      }
    },
  )

  it('a line inside a helix still resumes exactly there (plunging straight down)', async () => {
    const program = fileProgram(GOLDEN.helix)
    const scan = scanProgram(program.lines)
    const inside = scan.find((l) => l.arc && l.start[2] !== l.end[2] && l.line > 20)!.line + 1
    await equivalence(program, [inside], 'inside the helix')
  })
})

// docs/modes/z-reference.md#the-place-on-the-stock-top-df978
it('a start inside a tool run waits with a place that run has left uncut (DF978)', () => {
  const last = testPart.toolChanges!.at(-1)!
  const again = { at: [90, 5] as const, uncut: true as const }
  const program: SenderProgram = {
    ...testPart,
    toolChanges: testPart.toolChanges!.map((c) =>
      c === last ? { ...c, place: { at: [10, 5] as const, again } } : c,
    ),
  }
  const line = resumePoints(scanProgram(program.lines)).findLast(
    (p) => p.line > last.line + 3,
  )!.line
  const r = expectOk(resumeProgram(program, line, OPTS_FILE))
  expect(r.program.toolChanges![0]!.place).toEqual(again)
})
