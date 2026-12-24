/**
 * A brush drags with the spindle off, and nothing else does: read off the exported program and its
 * resume. Doc: docs/modes/surface-finish.md#the-spindle-stays-off
 */
import { describe, expect, it } from 'vitest'
import { expectErrCode, expectOk } from '../../shared/testing/result'
import { rpm } from '../library/library.fixture'
import { machineTopZ } from '../run/goto'
import { envelopeOf } from '../run/grbl/envelope'
import { machineSettings } from '../run/grbl/emulator/settings'
import { resumePoints, resumeProgram, scanProgram } from '../run/recovery'
import type { Toolpath, ToolpathTool } from '../toolpath/model'
import { NO_CLASS_STATS } from '../toolpath/stats'
import { brush, endMill } from '../toolpath/testing/fixtures'
import { exportProgram, programToolChanges, toMachiningProgram } from './export'
import { postGrbl } from './grbl/post'
import { exportInput, operation, OPTS, testMachine } from './post.fixture'

const MILL = endMill(6)
const BRUSH = brush(12)
const gcode = testMachine()
const manual = testMachine({ spindle: { control: 'manual', maxSpeed: rpm('24000') } })

/** One stroke along X at Z `z`. */
const stroke = (id: string, tool: ToolpathTool, spindleSpeed: number, z: number): Toolpath => ({
  planOperationId: id,
  tool: tool.id,
  spindleSpeed,
  passes: [
    {
      kind: 'finish',
      moves: [
        { kind: 'rapid', to: [-10, 5, 10], role: 'traverse' },
        { kind: 'rapid', to: [-10, 5, z], role: 'approach' },
        { kind: 'line', to: [60, 5, z], feed: 1000, role: 'cut' },
        { kind: 'rapid', to: [60, 5, 10], role: 'retract' },
      ],
    },
  ],
  stats: { cutLength: 0, rapidLength: 0, estimatedSeconds: 0, byClass: NO_CLASS_STATS },
})
const mill = (id: string, speed = 12000) => operation(stroke(id, MILL, speed, -1), MILL)
const brushed = (id: string, speed = 0) => operation(stroke(id, BRUSH, speed, -2), BRUSH)

/** What the spindle is told, and the feeds, in order. */
const story = (lines: readonly string[]) =>
  lines.flatMap((l) =>
    /^M3 /.test(l)
      ? [l]
      : l === 'M5'
        ? ['M5']
        : /^M0/.test(l)
          ? ['M0']
          : / F|^G1/.test(l)
            ? ['feed']
            : [],
  )

describe('a brush with the spindle off', () => {
  it('stops the spindle before the brush and starts it again for the next cutter', () => {
    const e = expectOk(
      exportProgram(exportInput([mill('a'), brushed('b'), mill('c')], gcode), OPTS),
    )
    expect(story(e.lines)).toEqual([
      'M3 S12000',
      'feed',
      ...['M5', 'M0', 'M5', 'feed'],
      ...['M5', 'M0', 'M3 S12000', 'feed'],
      'M5',
    ])
    expect(e.warnings.filter((w) => w.rule === 'spindleRange')).toEqual([])
  })

  it('a machine with a least speed does not start it for the brush', () => {
    const slow = testMachine({
      spindle: { control: 'gcode', minSpeed: rpm('8000'), maxSpeed: rpm('24000') },
    })
    const e = expectOk(exportProgram(exportInput([brushed('b')], slow), OPTS))
    expect(e.lines.some((l) => /M[34]\b/.test(l.replace(/\(.*\)/, '')))).toBe(false)
    expect(e.lines).toContain('M5')
    expect(e.warnings.filter((w) => w.rule === 'spindleRange')).toEqual([])
    // asked to turn more slowly than the spindle can: refused, not raised
    const err = expectErrCode(
      toMachiningProgram(exportInput([brushed('b', 3000)], slow), slow),
      'model.invariant',
    )
    expect(err.issues[0]?.rule).toBe('brushSpeed')
  })

  it('a hand-switched spindle: a pause asks for off, also for the first tool, and only then', () => {
    const first = expectOk(exportProgram(exportInput([brushed('b')], manual), OPTS)).lines
    expect(story(first)).toEqual(['M5', 'M0', 'feed', 'M5'])
    expect(first.find((l) => l.startsWith('M0'))).toMatch(/Stop the spindle/)
    const later = expectOk(
      exportProgram(exportInput([mill('a'), brushed('b')], manual), OPTS),
    ).lines
    // the tool change's own message asks for it already
    expect(later.filter((l) => l.startsWith('M0')).map((l) => l.slice(0, 20))).toEqual([
      'M0 ;Set spindle to 1',
      'M0 ;Stop spindle, in',
    ])
    // a cutter last: its stop is still asked for
    const back = expectOk(exportProgram(exportInput([brushed('b'), mill('a')], manual), OPTS)).lines
    expect(back.filter((l) => l.startsWith('M0')).at(-1)).toBe('M0 ;Stop the spindle')
  })

  it('no other tool may have the spindle off', () => {
    const err = expectErrCode(
      toMachiningProgram(exportInput([mill('a', 0)], gcode), gcode),
      'model.invariant',
    )
    expect(err.issues[0]?.rule).toBe('spindleOff')
    // nor through the post: a cutter after the brush without its own start
    const p = expectOk(toMachiningProgram(exportInput([brushed('b'), mill('c')], gcode), gcode))
    const at = p.blocks.findLastIndex((b) => b.kind === 'spindle')
    const cut = { ...p, blocks: p.blocks.filter((_, k) => k !== at) }
    expect(expectErrCode(postGrbl(cut, OPTS), 'model.invariant').issues.map((i) => i.rule)).toEqual(
      ['spindleOff'],
    )
  })

  it('a brush that turns gets its own speed', () => {
    const e = expectOk(exportProgram(exportInput([brushed('b', 3000)], gcode), OPTS))
    expect(story(e.lines)).toEqual(['M3 S3000', 'feed', 'M5'])
  })

  it('an air pass and a resume keep it off', () => {
    const input = exportInput([mill('a'), brushed('b'), mill('c')], gcode)
    const air = expectOk(exportProgram({ ...input, airPass: {} }, OPTS)).lines
    expect(air.some((l) => /^M3 /.test(l))).toBe(false)
    const e = expectOk(exportProgram(input, OPTS))
    const program = {
      lines: e.lines,
      sections: [],
      lineRoles: e.lineRoles,
      lineOps: e.lineOps,
      toolChanges: programToolChanges(e),
    }
    const starts = resumePoints(scanProgram(e.lines, program))
    expect(starts).toHaveLength(3)
    const leads = starts.map(
      ({ line }) =>
        expectOk(
          resumeProgram(program, line, {
            topZ: machineTopZ(envelopeOf(machineSettings(gcode))!),
            spinUpSeconds: 3,
            spindleControl: 'gcode',
          }),
        ).leadIn,
    )
    expect(leads.map((l) => l.some((x) => x.startsWith('M3 ')))).toEqual([true, false, true])
    // resumed at the brush's operation in the plan: the same
    const from = expectOk(exportProgram({ ...input, resumeFrom: 1 }, OPTS)).lines
    expect(story(from).slice(0, story(from).indexOf('feed'))).not.toContain('M3 S12000')
  })
})
