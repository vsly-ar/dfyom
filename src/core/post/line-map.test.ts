// Hardening DF225 R2: roles through the program, the post's line → block map and what Run reads
// from it. Doc: docs/architecture/grbl.md#line-map-hardening-df225-r2
import { describe, expect, it } from 'vitest'
import { expectOk } from '../../shared/testing/result'
import { toolChanges } from '../run/journal'
import { zeroLevelAt } from '../run/grbl/sender'
import { scanProgram } from '../run/recovery'
import { programSections, senderProgram } from '../run/job'
import { commentLine } from './grbl/format'
import { postGrblMapped } from './grbl/post'
import { exportProgram, programToolChanges, type ExportInput, type ProgramExport } from './export'
import { OPTS, testPartExport } from './post.fixture'
import { drillBlocks, NO_ROLE, roleOfCode, type MachiningProgram } from './program'

const MOTION = /^(G53 )?(G[0-3] )?[XYZ]-?\d/

/** The test part with tool 2's run touching off on a floor 1 mm down (DF69: spot and pause). */
function zRefExport(): ExportInput {
  const input = testPartExport()
  const ops = input.operations.map((o, k) =>
    k === 1 ? { ...o, zRef: { label: 'Floor', level: -1, at: [5, 5] as const, top: false } } : o,
  )
  return { ...input, operations: ops }
}

const cases: [string, () => ProgramExport][] = [
  ['test part', () => expectOk(exportProgram(testPartExport(), OPTS))],
  [
    'first tool not loaded',
    () => expectOk(exportProgram(testPartExport(), { ...OPTS, firstToolLoaded: false })),
  ],
  ['Z reference off the top', () => expectOk(exportProgram(zRefExport(), OPTS))],
  [
    'resumed at the third operation',
    () =>
      expectOk(
        exportProgram({ ...testPartExport(), resumeFrom: 2 }, { ...OPTS, firstToolLoaded: false }),
      ),
  ],
]

/** The pre-R2 reading of the markers from the text (what files still get). */
const MARKER = /^\(DFYOM TOOL CHANGE (\d+): ([^()]*)\)$/
const MARKER_PAUSE = /^M0( ;.*)?$/

/** The pre-R2 progress labels: comment blocks and markers matched by text. */
function sectionsByText(e: ProgramExport): { fromLine: number; label: string }[] {
  const labels = new Set(
    e.program.blocks.flatMap((b) => (b.kind === 'comment' ? [commentLine(b.text)] : [])),
  )
  const out: { fromLine: number; label: string }[] = []
  let op = ''
  let tool = ''
  e.lines.forEach((line, i) => {
    const m = MARKER.exec(line)
    if (m) tool = `tool ${m[1]}: ${m[2]}`
    else if (labels.has(line)) op = line.slice(1, -1)
    else return
    const label = [op, tool].filter((x) => x !== '').join(' · ')
    if (out.at(-1)?.label !== label) out.push({ fromLine: i + 1, label })
  })
  return out
}

describe.each(cases)('line map: %s', (_, make) => {
  const e = make()

  it('has one entry per line; the header and the footer are the post’s own', () => {
    expect(e.lineBlocks).toHaveLength(e.lines.length)
    expect(e.lineRoles).toHaveLength(e.lines.length)
    expect(e.lineOps).toHaveLength(e.lines.length)
    expect(e.lineBlocks[0]).toBe(-1)
    expect(e.lineBlocks.at(-1)).toBe(-1)
    expect(e.lines.at(-1)).toBe('M30')
    // blocks appear in order
    let last = -1
    for (const k of e.lineBlocks)
      if (k >= 0) {
        expect(k).toBeGreaterThanOrEqual(last)
        last = k
      }
  })

  it('gives every motion line a role and no other line one', () => {
    e.lines.forEach((line, i) => {
      const role = e.lineRoles[i]!
      expect(role !== NO_ROLE, `${i + 1}: ${line}`).toBe(MOTION.test(line))
      expect(roleOfCode(role) !== undefined || role === NO_ROLE).toBe(true)
    })
  })

  it('carries the role and operation of the move each line was written for', () => {
    e.lines.forEach((line, i) => {
      const k = e.lineBlocks[i]!
      const b = k < 0 ? undefined : e.program.blocks[k]
      if (b !== undefined && (b.kind === 'rapid' || b.kind === 'feed' || b.kind === 'arc')) {
        expect(roleOfCode(e.lineRoles[i]!), `${i + 1}: ${line}`).toBe(b.role)
        expect(e.lineOps[i]).toBe(b.op)
      }
      // DF225 P1: a drill cycle's expanded lines all map to its block, role `drill`
      if (b?.kind === 'drill') {
        expect(roleOfCode(e.lineRoles[i]!), `${i + 1}: ${line}`).toBe('drill')
        expect(e.lineOps[i]).toBe(b.op)
      }
      if (k < 0) expect(e.lineOps[i]).toBe(-1)
    })
    // every motion block of the toolpaths reaches the text with its role (none is lost)
    const written = new Set(e.lineBlocks)
    const roles = new Set(e.program.blocks.flatMap((b) => ('role' in b ? [b.role] : [])))
    for (const role of roles)
      expect(
        e.lines.some(
          (_, i) => roleOfCode(e.lineRoles[i]!) === role && written.has(e.lineBlocks[i]!),
        ),
      ).toBe(true)
  })

  it('starts each operation at its label comment', () => {
    for (const [k, b] of e.program.blocks.entries()) {
      if (b.kind !== 'comment' || b.op === undefined) continue
      const first = e.lineOps.indexOf(b.op)
      if (e.program.blocks.findIndex((x) => x.op === b.op) !== k) continue
      expect(e.lines[first]).toBe(commentLine(b.text))
      expect(e.lineBlocks[first]).toBe(k)
    }
  })

  it('finds the tool changes as the text markers do', () => {
    const mapped = programToolChanges(e)
    const byText = toolChanges(e.lines).map((c) => ({
      ...c,
      pauses: MARKER_PAUSE.test(e.lines[c.line] ?? ''),
    }))
    expect(mapped.map(({ level: _, ...c }) => c)).toEqual(byText)
    // the Z0 surface's level is data; the text says the same
    for (const c of mapped)
      expect(c.level ?? 0).toBeCloseTo(zeroLevelAt({ lines: e.lines }, c.line), 2)
    expect(mapped.length).toBeGreaterThan(0)
    // the post's own lines before a marker: the lifts are retract and traverse
    for (const [i, line] of e.lines.entries())
      if (line.startsWith('G53 G0 Z')) expect(roleOfCode(e.lineRoles[i]!)).toBe('retract')
      else if (line.startsWith('G53 G0 X')) expect(roleOfCode(e.lineRoles[i]!)).toBe('traverse')
  })

  it('gives Run the same sections and scan as the text', () => {
    expect(programSections(e)).toEqual(sectionsByText(e))
    const p = senderProgram(e)
    expect(p.lineRoles).toBe(e.lineRoles)
    expect(p.lineOps).toBe(e.lineOps)
    expect(scanProgram(p.lines, { toolChanges: p.toolChanges })).toEqual(scanProgram(p.lines))
  })
})

describe('line map: the post', () => {
  const program: MachiningProgram = {
    name: 'P',
    setupName: 'S',
    units: 'mm',
    spindleControl: 'gcode',
    clearanceZ: 10,
    blocks: [
      { kind: 'toolChange', number: 1, tool: { name: 'T1', diameter: 6, type: 'flatEndMill' } },
      { kind: 'spindle', rpm: 10000 },
      { kind: 'rapid', to: [20_000, 0, 10], role: 'traverse', op: 0 },
      { kind: 'feed', to: [20_000, 0, -1], feed: 300, role: 'plunge', op: 0 },
      // a huge radius: written as G1 chords, each with the arc's block and role
      {
        kind: 'arc',
        to: [0, 20_000, -1],
        i: -20_000,
        j: 0,
        cw: false,
        feed: 500,
        role: 'cut',
        op: 0,
      },
      { kind: 'rapid', to: [0, 20_000, 10], role: 'retract', op: 0 },
    ],
  }

  it('maps chords, dropped and post-made lines', () => {
    const p = expectOk(postGrblMapped(program, OPTS))
    const chords = p.lines.flatMap((_, i) => (p.block[i] === 4 ? [i] : []))
    expect(chords.length).toBeGreaterThan(10)
    for (const i of chords) expect(roleOfCode(p.role[i]!)).toBe('cut')
    // the header's and the footer's clearance moves are the post's own retracts
    const g0 = p.lines.indexOf('G0 Z10')
    expect([p.block[g0], roleOfCode(p.role[g0]!)]).toEqual([-1, 'retract'])
    // the loaded first tool: its marker is the block's only line
    const marker = p.lines.findIndex((l) => l.startsWith('(DFYOM TOOL CHANGE 1'))
    expect(p.block[marker]).toBe(0)
    expect(p.block.filter((k) => k === 0)).toHaveLength(1)
  })

  it('writes a drill block as its expansion, every line mapped to it (DF225 P1)', () => {
    const cycle = {
      kind: 'drill',
      at: [5, 5],
      top: 0,
      bottom: -6,
      cycle: 'peck',
      peck: 2,
      retract: 2,
      feed: 100,
      op: 0,
    } as const
    const drilled: MachiningProgram = {
      ...program,
      blocks: [
        ...program.blocks.slice(0, 2),
        { kind: 'rapid', to: [5, 5, 2], role: 'approach', op: 0 },
        cycle,
      ],
    }
    const p = expectOk(postGrblMapped(drilled, OPTS))
    const lines = p.lines.flatMap((l, i) => (p.block[i] === 3 ? [l] : []))
    // the moves of `drillBlocks`, written by the GRBL post (no G81–G83)
    expect(lines).toEqual([
      'G1 Z-2 F100',
      'G0 Z2',
      'Z-1.5',
      'G1 Z-4',
      'G0 Z2',
      'Z-3.5',
      'G1 Z-6',
      'G0 Z2',
    ])
    expect(drillBlocks(cycle, 'mm')).toHaveLength(lines.length)
    p.block.forEach((k, i) => k === 3 && expect(roleOfCode(p.role[i]!)).toBe('drill'))
  })
})
