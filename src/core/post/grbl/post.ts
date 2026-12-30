/**
 * GRBL 1.1 post-processor: MachiningProgram → gCode text. The only post (DF225 P1): the seam a
 * second one would plug into is written down in
 * docs/architecture/grbl.md#post-processor-seam-hardening-df225-p1, not built.
 * Doc: docs/architecture/grbl.md#post-processor-task-211
 *
 * Pure and deterministic: same program and options → byte-identical text (LF, final newline,
 * no dates). Modal suppression, number formatting, header, tool changes and footer follow the
 * output dialect in the doc.
 */
import type { Issue } from '../../../shared/errors/app-error'
import { fail, Ok, type AppResult } from '../../../shared/result'
import type { MoveRole, Vec3 } from '../../toolpath/model'
import {
  drillBlocks,
  NO_ROLE,
  roleCode,
  type Block,
  type MachiningProgram,
  type PostedProgram,
  type ProgramTool,
  type ProgramZRef,
  type SetupHeader,
} from '../program'
import {
  headChangeLine,
  LEG_NO_TOOL_TEXT,
  LEG_ZERO_TEXT,
  MODULE_OFF_TEXT,
  MODULE_ON_TEXT,
  TOOL_OUT_TEXT,
} from './head-change'
import {
  commentLine,
  fitName,
  formatNumber,
  MAX_ABS_VALUE,
  MAX_LINE_BYTES,
  pauseLine,
  toolChangeMarker,
} from './format'
import { stickoutLine, stickoutText } from './stickout-text'
import { namedComment, zeroLine } from './zero-line'

export interface PostOptions {
  /** Generator string for the header (e.g. `DFYOM 0.1.42`); tests pass a fixed one. */
  readonly generator: string
  /** Dwell after `M3` (s); GRBL does not wait for the spindle. Default 3. */
  readonly spinUpSeconds?: number
  /** The first tool is already in the spindle: no `M0` for it. Default true. */
  readonly firstToolLoaded?: boolean
}

export const DEFAULT_SPIN_UP_SECONDS = 3

/** The tool-change message's type word (grbl.md#pause-messages-hardening-df63). */
const TYPE_WORD: Readonly<Record<ProgramTool['type'], string>> = {
  flatEndMill: 'flat',
  bullNoseEndMill: 'bull nose',
  ballEndMill: 'ball',
  drill: 'drill',
  chamferMill: 'chamfer',
  taperedBallEndMill: 'tapered ball',
  cornerRoundingMill: 'corner rounding',
  brush: 'brush',
}

const MM_PER_INCH = 25.4
const AXES = ['X', 'Y', 'Z'] as const
/** An arc whose written chord is below this many resolution units is written as `G1`. */
const MIN_ARC_CHORD_UNITS = 10
/** An arc whose sagitta is at most this many resolution units is written as `G1`. */
const ARC_FLAT_STEPS = 0.5
/**
 * Arcs of a larger radius (mm) are written as `G1` chords: GRBL holds I/J in float32, whose step
 * at 10 m is ≈ 0.001 mm, so its centre (and its `error:33` check) would drift.
 */
export const ARC_HUGE_RADIUS = 10_000
/** Max sagitta of each chord of a huge-radius arc (mm): one mm resolution step. */
const ARC_HUGE_TOLERANCE = 0.001
/** GRBL's arc target check (gc_execute_line, error:33), mm. */
const ARC_RADIUS_ERROR = 0.005
const ARC_RADIUS_ERROR_REL = 0.001
/**
 * Max distance (mm) along the arc between the intended end and the one GRBL computes, beyond
 * rounding (plus 4 resolution steps): catches wrap-arounds and direction flips only.
 */
const ARC_SWEEP_TOLERANCE = 0.005
const ARC_SWEEP_STEPS = 4

type Motion = 'G0' | 'G1' | 'G2' | 'G3'

/** Units of the text: factor from mm, decimals of coordinates. */
interface Units {
  readonly perMm: number
  readonly decimals: number
}

/**
 * The gCode lines of `program` with the line → block map and the line roles (hardening DF225 R2,
 * docs/architecture/grbl.md#line-map-hardening-df225-r2). The text does not depend on the roles.
 */
export function postGrblMapped(
  program: MachiningProgram,
  opts: PostOptions,
): AppResult<PostedProgram> {
  const issues = validate(program, opts)
  if (issues.length > 0)
    return fail('model.invariant', `${issues.length} invalid program value(s)`, {
      issues,
      where: 'postGrbl',
    })
  return new Writer(program, opts).write()
}

/** The gCode lines of `program` (no line ends). */
export function postGrblLines(program: MachiningProgram, opts: PostOptions): AppResult<string[]> {
  return postGrblMapped(program, opts).map((p) => p.lines)
}

/** gCode text of `program`: LF line ends and a final newline. */
export function postGrbl(program: MachiningProgram, opts: PostOptions): AppResult<string> {
  return postGrblLines(program, opts).map((lines) => `${lines.join('\n')}\n`)
}

function validate(p: MachiningProgram, opts: PostOptions): Issue[] {
  const issues: Issue[] = []
  const perMm = p.units === 'in' ? 1 / MM_PER_INCH : 1
  /**
   * `v` as written is `v × scale` (lengths and feeds: `perMm`; rpm: 1). `decimals`: the written
   * value must stay > 0 with that many decimals.
   */
  const num = (path: (string | number)[], v: number, scale = perMm, decimals?: number) => {
    const w = v * scale
    if (!Number.isFinite(w) || Math.abs(w) > MAX_ABS_VALUE)
      issues.push({ path, message: `must be finite and within ±${MAX_ABS_VALUE}`, rule: 'range' })
    else if (decimals !== undefined && !(w > 0 && formatNumber(w, decimals) !== '0'))
      issues.push({ path, message: 'must be > 0 when written', rule: 'positive' })
  }
  num(['clearanceZ'], p.clearanceZ)
  if (p.toolChangeAt !== undefined) {
    num(['toolChangeAt', 'z'], p.toolChangeAt.z)
    p.toolChangeAt.xy?.forEach((v, a) => num(['toolChangeAt', 'xy', a], v))
  }
  const spin = opts.spinUpSeconds ?? DEFAULT_SPIN_UP_SECONDS
  if (!Number.isFinite(spin) || spin < 0 || spin > 3600)
    issues.push({ path: ['spinUpSeconds'], message: 'must be 0..3600 s', rule: 'range' })
  let spindleOn = false
  // a brush drags with the spindle off (docs/modes/surface-finish.md#the-spindle-stays-off)
  let brush = false
  // DF234 LZ4: what may stand while the laser is the head (docs/architecture/grbl.md#laser-marks)
  let laser = false
  let heads = 0
  let height: number | undefined
  const bad = (k: number, rule: string, message: string) =>
    issues.push({ path: ['blocks', k], message, rule })
  p.blocks.forEach((b, k) => {
    const at = ['blocks', k]
    if (b.kind === 'head') {
      num([...at, 'z'], b.z)
      heads++
      if (b.n !== heads) bad(k, 'headNumber', `head change ${heads} is numbered ${b.n}`)
      if ((b.head === 'laser') === laser) bad(k, 'headOrder', `the ${b.head} is the head already`)
      if (p.airPass !== undefined) bad(k, 'airPassHead', 'a head change in an air pass')
      laser = b.head === 'laser'
      spindleOn = false
      height = undefined
      return
    }
    if (b.kind === 'air' && !laser) bad(k, 'laserAir', 'air assist without the laser')
    if (laser) {
      if (b.kind === 'feed') {
        num([...at, 'feed'], b.feed, perMm, 1)
        b.to.forEach((v, a) => num([...at, 'to', a], v))
        if (b.power === undefined) bad(k, 'laserPower', 'a feed move without a laser power')
        // a fill's overscan feeds dark (LZ6); a stroke's power must not round to that
        else if (b.power !== 0) num([...at, 'power'], b.power, 1, 0)
        // the beam would burn one spot while Z moves
        if (height === undefined || formatNumber(height, 4) !== formatNumber(b.to[2], 4))
          bad(k, 'laserZ', 'a feed move with the laser on must keep its Z')
        height = b.to[2]
        return
      }
      if (b.kind === 'rapid') height = b.to[2]
      else if (b.kind !== 'comment' && b.kind !== 'air') {
        bad(k, 'laserBlock', `a ${b.kind} block while the laser is the head`)
        return
      }
    } else if (b.kind === 'feed' && b.power !== undefined)
      bad(k, 'laserPower', 'a laser power while the spindle is the head')
    if (b.kind === 'rapid' || b.kind === 'feed' || b.kind === 'arc')
      b.to.forEach((v, a) => num([...at, 'to', a], v))
    // DF225 P1: a drill cycle's values; its expanded moves lie between them
    if (b.kind === 'drill') {
      b.at.forEach((v, a) => num([...at, 'at', a], v))
      for (const z of ['top', 'bottom', 'retract'] as const) num([...at, z], b[z])
    }
    if (b.kind === 'feed' || b.kind === 'arc' || b.kind === 'drill') {
      num([...at, 'feed'], b.feed, perMm, 1)
      // an air pass runs with the spindle off (docs/modes/run-air-pass.md#program)
      if (!spindleOn && !brush && p.airPass === undefined)
        issues.push({ path: at, message: 'feed move with the spindle off', rule: 'spindleOff' })
    }
    if (b.kind === 'arc') {
      // huge radii go out as chords (Writer.arc): their I/J are never written
      if (!(Math.hypot(b.i, b.j) > ARC_HUGE_RADIUS)) {
        num([...at, 'i'], b.i)
        num([...at, 'j'], b.j)
      }
      if (b.i === 0 && b.j === 0)
        issues.push({ path: at, message: 'arc without a radius', rule: 'arcRadius' })
    }
    if (b.kind === 'spindle') {
      if (p.airPass !== undefined)
        issues.push({ path: at, message: 'spindle block in an air pass', rule: 'airPassSpindle' })
      if (b.rpm !== 'off') num([...at, 'rpm'], b.rpm, 1, 0)
      spindleOn = b.rpm !== 'off'
    }
    if (b.kind === 'dwell') {
      // to 1 ms, as written; at most what a spin-up may last
      if (!(b.seconds >= 0.001 && b.seconds <= 3600))
        issues.push({ path: [...at, 'seconds'], message: 'must be 0.001 to 3600 s', rule: 'dwell' })
    }
    if (b.kind === 'pause') spindleOn = false
    if (b.kind === 'toolChange') {
      num([...at, 'tool', 'diameter'], b.tool.diameter)
      if (!Number.isInteger(b.number) || b.number < 1)
        issues.push({ path: [...at, 'number'], message: 'must be 1, 2, …', rule: 'integer' })
      spindleOn = false
      brush = b.tool.type === 'brush'
    }
  })
  if (p.laserFile !== undefined && (heads !== 1 || p.blocks[0]?.kind !== 'head'))
    issues.push({ path: ['blocks'], message: 'a laser file is the laser alone', rule: 'headOrder' })
  if (laser && p.laserFile === undefined)
    issues.push({ path: ['blocks'], message: 'the program ends on the laser', rule: 'headOrder' })
  return issues
}

/** DF291: a tilted setup's hinge edge on the machine, as the operator sees it. */
const HINGE_SIDE = {
  front: 'towards you',
  back: 'away from you',
  left: 'on the left',
  right: 'on the right',
} as const

class Writer {
  private readonly lines: string[] = []
  private readonly units: Units
  /** Last written axis words (text) and the float position they stand for; undefined = unknown. */
  private readonly text: (string | undefined)[] = [undefined, undefined, undefined]
  private readonly pos: (number | undefined)[] = [undefined, undefined, undefined]
  private motion: Motion | undefined
  private feed: string | undefined
  private toolLoaded = false
  /**
   * Z reference level of the current tool run (mm, setup frame, ≤ 0; DF69): every Z word is
   * written shifted by −level, so Z0 is on the run's reference surface.
   */
  private level = 0
  /** The spindle was started and not stopped since: a manual one still needs its stop. */
  private turning = false
  /** The tool of the stretch is a brush, and whether a pause already had the spindle stopped. */
  private brush = false
  private stopped = false
  /** DF234 LZ4: the laser's last written `S` while it is the head; undefined: the spindle is. */
  private power: string | undefined
  /** The Z a head change asked to keep (mm): the post's own moves never go below it again. */
  private keepZ = -Infinity
  private readonly issues: Issue[] = []
  /** Line map (DF225 R2): the block each line is written for (−1: the post's own) and its role. */
  private readonly blockOf: number[] = []
  private readonly roleOf: number[] = []
  private at = -1
  /** The line the header's `Generator:` comment is on: what the whole program needs goes before it. */
  private headerEnd = 0
  /**
   * DF831: the program's spindle never starts (a setup that mills nothing, the laser after its
   * zeroing tool): no stop says to stop it.
   */
  private readonly zeroOnly: boolean

  constructor(
    private readonly p: MachiningProgram,
    private readonly opts: PostOptions,
  ) {
    this.units =
      p.units === 'in' ? { perMm: 1 / MM_PER_INCH, decimals: 4 } : { perMm: 1, decimals: 3 }
    this.zeroOnly = p.laserFile === undefined && p.zeroBy !== undefined
  }

  write(): AppResult<PostedProgram> {
    const head = this.p.blocks.find((b) => b.kind === 'toolChange')
    this.level = (head?.zRef ?? this.p.laserFile?.zRef)?.level ?? 0
    this.header()
    this.p.blocks.forEach((b, k) => {
      this.at = k
      this.block(b, k)
    })
    this.at = -1
    this.footer()
    this.homingComment()
    for (const [k, l] of this.lines.entries())
      if (l.length > MAX_LINE_BYTES)
        this.issues.push({
          path: ['lines', k],
          message: `line over ${MAX_LINE_BYTES} bytes: ${l}`,
          rule: 'lineLength',
        })
    if (this.issues.length > 0)
      return fail('model.invariant', `${this.issues.length} block(s) cannot be written`, {
        issues: this.issues,
        where: 'postGrbl',
      })
    return Ok({
      lines: this.lines,
      block: Int32Array.from(this.blockOf),
      role: Uint8Array.from(this.roleOf),
    })
  }

  /**
   * SF1: a program that lifts in machine coordinates (`G53`, the stops) says in its header that it
   * needs a homed machine: on another, `G53 G0 Z…` can go down into the stock. DFYOM's sender runs
   * homed only (docs/architecture/grbl.md#tool-change-position-hardening-df169).
   */
  private homingComment(): void {
    if (!this.lines.some(usesMachineCoordinates)) return
    this.lines.splice(this.headerEnd, 0, commentLine(HOME_FIRST_TEXT))
    this.blockOf.splice(this.headerEnd, 0, -1)
    this.roleOf.splice(this.headerEnd, 0, NO_ROLE)
  }

  // ── Sections ──────────────────────────────────────────────────────────────────────────

  private header(): void {
    const p = this.p
    this.comment(`Program: ${p.name}`)
    if (p.piece !== undefined) this.comment(p.piece)
    if (p.setup === undefined) this.comment(`Setup: ${p.setupName}`)
    else {
      // (a laser file has no tool that reaches anywhere)
      const { overreach: _, belowStock: _below, ...laser } = p.setup
      this.setupComments(p.laserFile === undefined ? p.setup : laser)
    }
    this.comment(`Units: ${p.units === 'in' ? 'inch' : 'mm'}`)
    if (p.laserFile !== undefined) this.laserFileComments(p.laserFile)
    const seen = new Set<number>()
    for (const b of p.blocks) {
      if (b.kind !== 'toolChange' || seen.has(b.number)) continue
      seen.add(b.number)
      const d = this.coord(b.tool.diameter)
      const set = this.stickout(b.tool)
      const stickout = set === undefined ? '' : `, ${set}`
      // DF69: a reference off the up face is named (the run where the tool first comes in)
      const z0 = b.zRef !== undefined && !b.zRef.top ? `, Z0 on ${b.zRef.label}` : ''
      const head = `Tool ${b.number}: `
      const dia = `, dia ${d} ${p.units}`
      const room = MAX_LINE_BYTES - 2
      const whole = (tail: string) => fitName(head, b.tool.name, tail, 999).length <= room
      if (z0 === '' && stickout === '') this.out(namedComment(head, b.tool.name, dia))
      else if (whole(dia + z0 + stickout))
        this.out(`(${fitName(head, b.tool.name, dia + z0 + stickout, room)})`)
      else {
        // DF138 F6: the name is never cut for the optional facts; they go on a second line
        // (the stickout stays on the first while it fits)
        let first = dia
        const rest: string[] = []
        if (whole(first + stickout)) first += stickout
        else rest.push(stickout)
        if (z0 !== '') rest.push(z0)
        this.out(`(${fitName(head, b.tool.name, first, room)})`)
        // one line while they fit, else one more line each
        const more = `Tool ${b.number} `
        let line = ''
        for (const t of rest.map((x) => x.slice(2))) {
          const joined = line === '' ? t : `${line}, ${t}`
          if (line === '' || (more + joined).length <= room) line = joined
          else {
            this.comment(more + line)
            line = t
          }
        }
        this.comment(more + line)
      }
    }
    // DF831: a setup that mills nothing: its one tool only takes Z0 for the laser
    if (this.zeroOnly && p.zeroBy === 'leg') {
      this.comment(LEG_NO_TOOL_TEXT)
      this.comment(LEG_ZERO_TEXT)
    } else if (this.zeroOnly) this.comment('Laser only: zero Z with T1, the spindle stays off')
    if (p.airPass !== undefined)
      this.comment(`AIR PASS: spindle off, Z raised ${this.coord(p.airPass.lift)} ${p.units}`)
    this.headerEnd = this.lines.length
    this.comment(`Generator: ${this.opts.generator}`)
    this.modes()
    // a laser file starts where its work does: the module may hang below the tool's tip, so the
    // milling's clearance is no safe height for it
    const [first] = p.blocks
    if (p.laserFile !== undefined && first?.kind === 'head') this.keepZ = first.z
    // DF831: nor is it while nothing is milled: from the start on (the module is mounted)
    const head = p.blocks.find((b) => b.kind === 'head')
    if (this.zeroOnly && head?.kind === 'head') this.keepZ = head.z
    this.clearance()
  }

  /** What the operator does around a laser file: docs/architecture/grbl.md#split-files. */
  private laserFileComments(f: NonNullable<MachiningProgram['laserFile']>): void {
    if (f.zero === undefined)
      this.comment('LASER FILE: run it after the milling file, with the same X Y Z zero')
    else if (f.zero === 'leg') {
      this.comment('LASER FILE: zero X Y, and Z with the laser leg')
      this.comment(LEG_NO_TOOL_TEXT)
      this.comment(LEG_ZERO_TEXT)
    } else {
      // DF831: nothing milled: the tool that takes Z0, and its stickout
      this.out(
        `(${fitName('LASER FILE: zero X Y, and Z with ', f.zero.name, '', MAX_LINE_BYTES - 2)})`,
      )
      this.comment(
        `S${stickoutText({ stickout: f.zero.stickout, exact: true }, this.p.units).slice(1)}: the focus counts from its tip`,
      )
    }
    this.comment('Spindle at rest and switched off, laser safety glasses on')
    if (f.zRef !== undefined && !f.zRef.top)
      this.comment(`Z0 stays as the last tool took it: on ${f.zRef.label}`)
    if (f.toolOut) this.comment(TOOL_OUT_TEXT)
    if (f.moduleOn) this.comment(MODULE_ON_TEXT)
    if (this.p.spindleControl === 'manual') this.comment('Note your $30 and $31 first')
    for (const l of f.before) this.comment(`Send before this file: ${l}`)
    for (const l of f.after) this.comment(`Send after this file: ${l}`)
    if (this.p.spindleControl === 'manual')
      this.comment('Send after this file: your own $30 and $31')
  }

  /** The setup instructions (DF58): docs/architecture/grbl.md#setup-header-hardening-df58. */
  private setupComments(h: SetupHeader): void {
    const [x, y, z] = h.stock.map((v) => this.coord(v))
    const corner = h.corner.replace(' ', '-')
    this.comment(`Setup ${h.number} of ${h.count}: ${this.p.setupName}`)
    this.comment(`Stock X ${x} Y ${y} Z ${z} ${this.p.units} on the machine`)
    this.comment(`Faces: ${h.up} up, ${h.front} towards you, ${h.right} on the right`)
    if (h.fromFirst !== undefined) this.comment(`From setup 1: ${h.fromFirst}`)
    if (h.moduleOff && this.p.laserFile === undefined) this.comment(MODULE_OFF_TEXT)
    // SM-10c: a tilted setup: the fixture, the plane, the zero on the footprint, Z0 on the plane
    const tilt = h.tilt
    if (tilt !== undefined) {
      this.out(
        `(${fitName('Tilt: ', tilt.plane, `, ${formatNumber(tilt.angle, 3)} deg about the ${tilt.hinge}`, MAX_LINE_BYTES - 2)})`,
      )
      this.comment(`Fixture: ${tilt.fixture} under the stock, the plane level on the machine`)
      // DF291: where the hinge edge goes (the fixture's low side) and the corner on it
      this.comment(`Hinge edge ${HINGE_SIDE[tilt.side]}, on the low side of the fixture`)
      const corner = 'front-left corner of the stock seen from above'
      if (h.zero === undefined) this.comment(`Work zero G54 X0 Y0: ${corner}`)
      else this.comment(`Corner: ${corner}`)
      if (tilt.zeroEnd !== undefined)
        this.comment(`That corner is the ${tilt.zeroEnd} end of the hinge edge`)
      if (h.zero !== undefined) {
        const [zx, zy] = h.zero.map((v) => this.coord(v))
        this.comment(`Work zero G54 X0 Y0: X ${zx} Y ${zy} ${this.p.units} from that corner`)
      }
      this.planeZero(tilt)
      if (h.overreach !== undefined) this.reachComments(h.overreach, h.workholding === undefined)
      return
    }
    // tiling (DF184): docs/modes/tiling.md#run-t5; the zero of a later tile is on the mark
    const t = h.tile
    const placed = t === undefined || t.index === 0
    const name = `${corner} corner of the ${h.up} face`
    const atCorner = h.zero === undefined && h.zeroOn === undefined && h.zeroPart === undefined
    // DF1605: where it is on the machine first: the part's corner is another one when turned
    this.comment(
      `${atCorner ? 'Work zero G54 X0 Y0' : 'Corner'}: ${placed ? 'front left on the machine' : name}`,
    )
    if (placed) this.comment(`That corner is the ${name}`)
    if (t !== undefined && t.index === 0) this.comment(`Tile 1 of ${t.count}`)
    if (t !== undefined && t.index > 0) {
      const dir = t.axis === 'x' ? 'to the left, -X,' : 'towards you, -Y,'
      this.comment(
        `Tile ${t.index + 1} of ${t.count}: push the stock ${this.coord(t.push)} ${this.p.units} ${dir} after tile ${t.index}`,
      )
    }
    this.alignmentComments(h)
    // DF69: tool runs touching off elsewhere: docs/modes/z-reference.md#exported-gcode
    const refs = this.p.blocks.flatMap((b) => (b.kind === 'toolChange' ? [b.zRef] : []))
    const first = refs[0]
    if (first !== undefined && !first.top)
      this.out(namedComment('Z0 for tool 1 on ', first.label, ': see the first tool change'))
    else if (refs.some((z) => z !== undefined && !z.top))
      this.comment(`Z0 on the ${h.up} face for tool 1, later tools: see each tool change`)
    else this.comment(`Z0 on the ${h.up} face: the stock surface facing up`)
    // DF1588: a fact, not a finding: normal over a spoilboard
    if (h.belowStock !== undefined)
      this.comment(
        `Cuts go ${this.coord(h.belowStock)} ${this.p.units} below the stock: spoilboard under it`,
      )
    if (h.overreach !== undefined)
      this.reachComments(h.overreach, h.workholding === undefined && h.trusted !== true)
    if (h.workholding !== undefined) this.workholdingComments(h.workholding)
    this.trustedComments(h)
  }

  /**
   * DF1562: what a tilted setup's Z0 is on: the plane, below the highest point earlier cuts left,
   * or a floor of its own for the tools whose change names one.
   */
  private planeZero(tilt: NonNullable<SetupHeader['tilt']>): void {
    const refs = this.p.blocks.flatMap((b) => (b.kind === 'toolChange' ? [b.zRef] : []))
    const first = refs[0]
    // DF1557: the height left is never too large, for Z0; what must stay over the stock (an air
    // pass of the file) counts from the whole stock, said where the line above does not
    const raw = () =>
      this.comment(`Raw stock: ${this.coord(tilt.top)} ${this.p.units} above the plane`)
    if (first !== undefined && !first.top) {
      this.out(namedComment('Z0 for tool 1 on ', first.label, ': see the first tool change'))
      return raw()
    }
    const left = tilt.left ?? tilt.top
    this.comment(
      left === 'unknown'
        ? 'Z0 on the plane: at the height of the hinge edge'
        : `Z0 on the plane: ${this.coord(left)} ${this.p.units} ${HIGHEST}`,
    )
    if (tilt.left !== undefined) raw()
    if (refs.some((z) => z !== undefined && !z.top))
      this.comment('Z0 of later tools: see each tool change')
  }

  /**
   * The setup's workholding, one line per item, and the checked margin (WH-E): they replace
   * DF59's clamp note. Doc: docs/modes/workholding.md#program-and-run
   */
  private workholdingComments(w: NonNullable<SetupHeader['workholding']>): void {
    for (const line of w.items) this.comment(`Workholding: ${line}`)
    // DF132 H3: the holder the moves were checked with (docs/modes/tool-holder.md#run-mode)
    if (w.holder !== undefined) this.comment(`Holder: ${w.holder}`)
    // H6: a tool with its own holder, once per tool number
    const own = new Set<number>()
    for (const b of this.p.blocks)
      if (b.kind === 'toolChange' && b.tool.holder !== undefined && !own.has(b.number)) {
        own.add(b.number)
        this.comment(`Holder T${b.number}: ${b.tool.holder}`)
      }
    const margin = formatNumber(Math.round(w.margin * this.units.perMm * 1000) / 1000, 3)
    this.comment(`Every move checked: ${margin} ${this.p.units} clear of the workholding`)
  }

  /**
   * The moved work zero and the alignment points (alignment phase 1): docs/modes/alignment.md#export.
   */
  private alignmentComments(h: SetupHeader): void {
    const unit = this.p.units
    if (h.zero !== undefined || h.zeroOn !== undefined || h.zeroPart !== undefined) {
      const [x, y] = (h.zero ?? [0, 0]).map((v) => this.coord(v))
      this.comment(`Work zero G54 X0 Y0: X ${x} Y ${y} ${unit} from that corner`)
    }
    if (h.zeroOn !== undefined)
      this.out(`(${fitName('Work zero on ', h.zeroOn, '', MAX_LINE_BYTES - 2)})`)
    // PF4: the part frame's corner (the offset above is the frame's position from the stock's)
    if (h.zeroPart !== undefined)
      this.out(
        `(${fitName(`Work zero on the ${h.zeroPart.corner.replace(' ', '-')} corner of part `, h.zeroPart.part, '', MAX_LINE_BYTES - 2)})`,
      )
    const points = h.alignment ?? []
    if (points.length === 0) return
    const n = points.length
    this.comment(`Align ${n} point${n === 1 ? '' : 's'} after zeroing, spindle off:`)
    points.forEach((p, i) => {
      const at = ` at X ${this.coord(p.at[0])} Y ${this.coord(p.at[1])}`
      this.out(`(${fitName(`Align ${i + 1}: `, p.name, at, MAX_LINE_BYTES - 2)})`)
    })
  }

  /** DF1157: a trusted setup's note, in place of the clamp note. */
  private trustedComments(h: SetupHeader): void {
    if (h.trusted !== true) return
    const but = h.workholding === undefined ? 'Nothing' : 'Nothing but this workholding'
    this.comment(`${but} may stand beside the stock:`)
    this.comment('rapids go down there')
  }

  /**
   * The tool's reach past the stock sides and the clamp note (DF59): docs/architecture/grbl.md#setup-header-hardening-df58.
   */
  private reachComments(o: NonNullable<SetupHeader['overreach']>, clampNote = true): void {
    const unit = this.p.units
    // rounded up: the tool reaches at most this far
    const step = unit === 'in' ? 100 : 10
    const up = (mm: number) =>
      formatNumber(Math.ceil(mm * this.units.perMm * step - 1e-9) / step, 2)
    const clamp = this.p.setup?.clamp
    // DF64: with a clamp height the links pass over the clamps (docs/modes/safe-links.md#clamps)
    const clearance =
      clamp === undefined
        ? `clearance Z ${this.coord(this.p.clearanceZ)} ${unit}`
        : `Z ${this.coord(clamp.height)} ${unit}: links pass ${this.coord(clamp.margin)} ${unit} above them`
    const sides = (list: readonly [string, number][]) =>
      list.filter(([, v]) => v > 0).map(([name, v]) => `${name} ${up(v)}`)
    const x = sides([
      ['left', o.xMin],
      ['right', o.xMax],
    ])
    const y = sides([
      ['front', o.yMin],
      ['back', o.yMax],
    ])
    if (x.length + y.length === 0) {
      this.comment('Tool stays within the stock outline')
      if (clampNote) this.comment(`Keep clamps below ${clearance}`)
      return
    }
    const line = (parts: readonly string[]) =>
      `Tool reaches past stock: ${parts.join(', ')} ${unit}`
    const one = line([...x, ...y])
    if (one.length + 2 <= MAX_LINE_BYTES || x.length === 0 || y.length === 0) this.comment(one)
    else {
      this.comment(line(x))
      this.comment(line(y))
    }
    if (!clampNote) return
    if (clamp === undefined) this.comment(`Keep clamps clear of those sides, below ${clearance}`)
    else {
      this.comment('Keep clamps clear of those sides')
      this.comment(`Keep clamps below ${clearance}`)
    }
  }

  private modes(): void {
    this.out(`G90 G94 G17 ${this.p.units === 'in' ? 'G20' : 'G21'}`)
    this.out('G54')
    // an air pass: before any move, and again after each wait: a spindle started by hand stops
    if (this.p.airPass !== undefined) this.out('M5')
  }

  private footer(): void {
    this.clearance(false)
    this.out('M5')
    // (stopped by hand already before a laser stretch)
    if (
      this.p.spindleControl === 'manual' &&
      this.p.airPass === undefined &&
      this.keepZ === -Infinity &&
      !(this.brush && this.stopped)
    ) {
      this.pause('Stop the spindle')
    }
    this.out('M30')
  }

  private block(b: Block, k: number): void {
    switch (b.kind) {
      case 'comment':
        return this.comment(b.text)
      case 'toolChange':
        return this.toolChange(b.number, b.tool, b.zRef, b.onPlane)
      case 'spindle':
        return this.spindle(b.rpm)
      case 'pause':
        if (b.z !== undefined) this.keepZ = Math.max(this.keepZ, b.z)
        return this.plannedPause(b.text, b.lift === true)
      case 'head':
        return this.headChange(b)
      case 'air':
        return this.out(b.on === 'off' ? 'M9' : b.on)
      case 'rapid':
        return this.move('G0', b.to, b.role)
      case 'feed':
        return this.move('G1', b.to, b.role, b.feed, b.power)
      case 'arc':
        return this.arc(b, k)
      case 'dwell':
        // non-modal, `P` in seconds: the motion word and the feed stay
        return this.out(`G4 P${formatNumber(b.seconds, 3)}`)
      case 'drill':
        // GRBL 1.1 has no canned cycles (G81–G83): the cycle's moves, every line mapped to it
        for (const m of drillBlocks(b, this.p.units))
          this.move(
            m.kind === 'rapid' ? 'G0' : 'G1',
            m.to,
            m.role,
            m.kind === 'feed' ? m.feed : undefined,
          )
        return
    }
  }

  /**
   * Label, `M5`, retract, marker, `M0 ;Install Tn …`; the first tool only gets the marker unless
   * it is not loaded. Marker and `M0` carry the tool (grbl.md#pause-messages-hardening-df63).
   */
  private toolChange(
    number: number,
    tool: ProgramTool,
    zRef: ProgramZRef | undefined,
    onPlane: { readonly below?: number } | undefined,
  ): void {
    const first = !this.toolLoaded
    this.toolLoaded = true
    this.brush = tool.type === 'brush'
    this.stopped = false
    const manual = this.p.spindleControl === 'manual' && this.p.airPass === undefined
    // DF69: a first tool whose Z0 is off the up face pauses like a tool change
    const pauses =
      !first || this.opts.firstToolLoaded === false || (zRef !== undefined && !zRef.top)
    // line map (DF225 R2): the lines before the marker are the post's own (−1), so the block's
    // first line is its marker
    const block = this.at
    this.at = -1
    if (!first) {
      this.comment(`Tool change to T${number}: spindle off, retract`)
      this.out('M5')
      this.clearance(false)
    }
    // DF169: the spot (DF69), then up to the tool-change position (G53), then the spot's lines
    if (pauses && zRef !== undefined) this.touchOff(number, zRef)
    else if (pauses) this.toolChangeLift()
    // DF1562: nothing level to touch off on: the setup's own zero again
    if (pauses && zRef === undefined && onPlane !== undefined)
      this.comment(
        onPlane.below === undefined
          ? 'Set Z0 on the plane, as at the start of the setup'
          : `Set Z0 on the plane: ${this.depth(onPlane.below)} ${HIGHEST}`,
      )
    const spec = `, ${this.coord(tool.diameter)} ${this.p.units} ${TYPE_WORD[tool.type]}${this.taper(tool)}`
    // the stickout after the type (DF130, DF945), only while the whole name still fits
    const set = this.stickout(tool)
    const stickout = set === undefined ? '' : `, ${set}`
    const whole = (head: string, tail: string, room: number) =>
      fitName(head, tool.name, tail, 999).length <= room
    const markerFits = whole(`DFYOM TOOL CHANGE ${number}: `, spec + stickout, MAX_LINE_BYTES - 2)
    const markerSpec = markerFits ? spec + stickout : spec
    const message = this.installMessage(
      number,
      tool,
      zRef,
      spec,
      stickout,
      manual && !first,
      onPlane !== undefined,
    )
    // DF945: the number is never missing: on its own line when one of the two has no room for it
    if (set !== undefined && (!markerFits || (pauses && !message.includes(stickout))))
      this.out(stickoutLine(set))
    // Before the marker: the marker line must be followed directly by M0 (sender rule).
    if (!first && manual) this.comment('Stop the spindle')
    this.at = block
    this.out(toolChangeMarker(number, tool.name, markerSpec))
    if (!pauses) return
    this.out(message)
    this.stopped = !first
    this.level = zRef?.level ?? 0
    // The user jogged and re-zeroed Z while paused: forget the position and modal motion/feed,
    // and go back to clearance in the new WCS before the spindle starts.
    // (or left other modes: MDI in G91, another WCS): `restate`.
    this.turning = false
    this.restate()
    this.clearance()
  }

  /** `M0 ;Install Tn …`: the tool, its stickout and what to zero Z on, as much as fits whole. */
  private installMessage(
    number: number,
    tool: ProgramTool,
    zRef: ProgramZRef | undefined,
    spec: string,
    stickout: string,
    stop: boolean,
    onPlane: boolean,
  ): string {
    const head = `M0 ;`
    const verb = stop ? `Stop spindle, install T${number} ` : `Install T${number} `
    const room = MAX_LINE_BYTES - head.length
    // DF69: the surface on the pause message when the whole name still fits (before the stickout)
    // DF996: the stock top too, beside a faced surface
    const on =
      zRef === undefined
        ? onPlane
          ? 'the plane'
          : undefined
        : zRef.top
          ? stockTopName(zRef)
          : zRef.label
    const surface = on === undefined ? '' : ` on ${on}`
    // DF138 F6: the type word goes before the surface or the stickout does when the name already
    // says it ("Chamfer 82, 6.35 mm chamfer" → "Chamfer 82, 6.35 mm")
    const typed = TYPE_WORD[tool.type]
    const bare = `, ${this.coord(tool.diameter)} ${this.p.units}${this.taper(tool)}`
    const short = tool.name.toLowerCase().includes(typed) ? bare : spec
    const whole = (tail: string) => fitName(verb, tool.name, tail, 999).length <= room
    const tails = [
      `${spec}${stickout}, then zero Z${surface}`,
      `${short}${stickout}, then zero Z${surface}`,
      `${bare}${stickout}, then zero Z${surface}`,
      `${spec}, then zero Z${surface}`,
      `${short}, then zero Z${surface}`,
      // DF996: the surface stays, the tool's size is on the marker line above
      ...(on === undefined ? [] : [`${bare}, zero Z${surface}`, `, zero Z${surface}`]),
      `${spec}${stickout}, then zero Z`,
      `${short}${stickout}, then zero Z`,
      `${spec}, then zero Z`,
      // the marker line above keeps the type: the name before the type word
      `${bare}, then zero Z`,
    ]
    // DF996: then the name is cut (the marker has it whole), not the surface
    const named = `, zero Z${surface}`
    const cut =
      on !== undefined && room - verb.length - named.length >= MIN_NAME ? named : undefined
    const tail =
      tails.find((t) => t.endsWith(surface) && whole(t)) ??
      cut ??
      tails.find(whole) ??
      `${spec}, then zero Z`
    return head + fitName(verb, tool.name, tail, room)
  }

  /**
   * Before a tool change pause (DF69): the rapid to the touch-off spot at the clearance height
   * and, for a surface other than the up face, where to zero Z
   * (docs/modes/z-reference.md#exported-gcode).
   */
  private touchOff(number: number, z: ProgramZRef): void {
    if (this.pos[2] === undefined) this.clearance()
    if (z.at !== undefined)
      this.emit('G0', [z.at[0], z.at[1], undefined], [false, false, false], [], 'traverse')
    this.toolChangeLift()
    const at = this.p.toolChangeAt
    // DF1592: no spot to go to: the surface is named, and that none of it is free
    const spot = z.at === undefined ? undefined : `X${this.coord(z.at[0])} Y${this.coord(z.at[1])}`
    if (z.top && z.stockTop !== undefined) {
      // DF996: the faced surface beside it is not the one
      const { faced, lower } = z.stockTop
      if (spot === undefined) this.comment(noSpot('the stock top'))
      else {
        // DF1692: whether this piece was cut there before is not known here
        const here = `Touch off Z here, ${spot}${z.stockTop.uncut === true ? ', if uncut' : ''}: `
        const on = 'Z0 on the stock top'
        // a spot metres from the zero: "set", then "the" goes, never the surface (DF1552)
        const texts = [`${here}set ${on}`, here + on]
        const fits = texts.find((t) => t.length <= MAX_LINE_BYTES - 2)
        this.comment(fits ?? `${here}Z0 on stock top`)
      }
      this.out(
        commentLine(
          fitName(
            'Touch off Z: not on ',
            faced,
            lower === undefined ? '' : `, ${this.depth(lower)} lower`,
            MAX_LINE_BYTES - 2,
          ),
        ),
      )
      return
    }
    if (z.top) {
      // DF169: away from the spot to change the tool: where to come back to (Run's "Move to …")
      if (spot === undefined) this.comment(noSpot('the stock top'))
      else if (at?.xy !== undefined)
        this.comment(`Touch off Z here, ${spot}: set Z0 on the stock top`)
      return
    }
    // DF1552: Run and the operator read the depth: a long name is cut, never the number
    this.out(zeroLine(number, z.label, this.depth(-z.level)))
    this.comment(
      spot === undefined
        ? noSpot('that surface')
        : `Touch off Z here, ${spot}: set Z0 on that surface`,
    )
  }

  /** A level below another in program units, as the Z reference lines write it. */
  private depth(mm: number): string {
    const text = formatNumber(mm * this.units.perMm, this.p.units === 'in' ? 4 : 2)
    return this.p.units === 'in' ? text : Number(text).toFixed(2)
  }

  /**
   * DF169: up to the machine's tool-change position before the pause, in machine coordinates so
   * it does not depend on the work zero: `G53 G0 Z…`, then `G53 G0 X… Y…` when set. The `M0` that
   * follows forgets the position (docs/architecture/grbl.md#tool-change-position-hardening-df166).
   */
  private toolChangeLift(): void {
    const at = this.p.toolChangeAt
    if (at === undefined) return
    this.out(`G53 G0 Z${this.coord(at.z)}`, 'retract')
    if (at.xy !== undefined)
      this.out(`G53 G0 X${this.coord(at.xy[0])} Y${this.coord(at.xy[1])}`, 'traverse')
    this.motion = 'G0'
  }

  /**
   * A stop the plan asks for (`pause` block): spindle off, up, `M0`. The user may have jogged and
   * changed modes meanwhile, so everything modal is stated again, as after a tool change; Z stays
   * zeroed as it was.
   */
  private plannedPause(text: string, lift = false): void {
    this.out('M5')
    this.clearance(false)
    if (lift) this.toolChangeLift()
    const manual =
      this.p.spindleControl === 'manual' && this.p.airPass === undefined && !this.zeroOnly
    this.pause(manual ? `Stop the spindle. ${text}` : text)
    this.turning = false
    this.restate()
    this.clearance()
  }

  /** After a stop: nothing modal and no position is taken for granted. */
  private restate(): void {
    this.text.fill(undefined)
    this.pos.fill(undefined)
    this.motion = undefined
    this.feed = undefined
    this.modes()
  }

  /**
   * DF234 LZ4 (docs/architecture/grbl.md#laser-marks): output off, up to the height the block
   * keeps, the marker, at which the sender switches GRBL's laser mode (never a `$` line here).
   * Then everything modal again, Z before X and Y, and for the laser `M4 S0`: power comes only
   * with a feed move's own `S`.
   */
  private headChange(b: Extract<Block, { kind: 'head' }>): void {
    const block = this.at
    this.at = -1
    this.out('M5')
    this.power = undefined
    this.keepZ = Math.max(this.keepZ, b.z)
    this.clearance(false)
    if (this.p.laserFile !== undefined) {
      // a file of its own: the settings were sent by hand, no marker
      this.at = block
      this.out('M4 S0')
      this.power = '0'
      return
    }
    if (b.head === 'laser' && this.turning && this.p.spindleControl === 'manual')
      this.pause('Stop the spindle')
    this.turning = false
    this.at = block
    this.out(
      headChangeLine({ n: b.n, to: b.head, ...(b.name === undefined ? {} : { name: b.name }) }),
    )
    this.restate()
    this.clearance()
    if (b.head !== 'laser') return
    this.out('M4 S0')
    this.power = '0'
  }

  private spindle(rpm: number | 'off'): void {
    if (rpm === 'off') {
      this.out('M5')
      // hand-switched: `M5` stops nothing, and no message has asked for it yet
      if (this.brush && !this.stopped && this.p.spindleControl === 'manual')
        this.pause('Stop the spindle: the brush runs without it')
      this.stopped = true
      this.turning = false
      return
    }
    this.stopped = false
    const s = formatNumber(rpm, 0)
    this.turning = true
    this.out(`M3 S${s}`)
    if (this.p.spindleControl === 'manual') {
      this.pause(`Set spindle to ${s} rpm`)
      return
    }
    const p = formatNumber(this.opts.spinUpSeconds ?? DEFAULT_SPIN_UP_SECONDS, 2)
    if (p !== '0') this.out(`G4 P${p}`)
  }

  // ── Motion ────────────────────────────────────────────────────────────────────────────

  /**
   * `G0 Z<clearanceZ>`. `force` (header, after a tool change's `M0`, where Z is unknown or in a
   * new WCS) writes it always; otherwise (before a tool change, footer) only when Z differs.
   */
  private clearance(force = true): void {
    const z = Math.max(this.p.clearanceZ, this.keepZ)
    this.emit('G0', [this.pos[0], this.pos[1], z], [false, false, force], [], 'retract')
  }

  private move(code: 'G0' | 'G1', to: Vec3, role: MoveRole, feed?: number, power?: number): void {
    this.emit(code, to, [false, false, false], [], role, feed, power)
  }

  private arc(b: Extract<Block, { kind: 'arc' }>, k: number): void {
    const [x0, y0] = this.pos
    const [tx0, ty0] = this.text
    if (x0 === undefined || y0 === undefined || tx0 === undefined || ty0 === undefined) {
      this.issues.push({
        path: ['blocks', k],
        message: 'arc from an unknown position',
        rule: 'arcStart',
      })
      return this.skip(b.to)
    }
    const u = this.units
    const cx = x0 + b.i
    const cy = y0 + b.j
    const full = b.to[0] === x0 && b.to[1] === y0
    // Written start (what GRBL holds) and end, in text units.
    const sx = Number(tx0)
    const sy = Number(ty0)
    const ex = Number(this.coord(b.to[0]))
    const ey = Number(this.coord(b.to[1]))
    const res = 10 ** -u.decimals
    if (!full && Math.hypot(ex - sx, ey - sy) < MIN_ARC_CHORD_UNITS * res - res / 2) {
      // Too short to write as an arc: GRBL would read near-equal ends as a full circle.
      return this.move('G1', b.to, b.role, b.feed)
    }
    // Flat arcs as G1: a line within half a resolution step of the arc is the same cut as
    // written. Huge radii (offsets of fitted curves) as G1 chords within 0.001 mm: GRBL computes
    // I/J in float32 (docs/architecture/grbl.md#output-dialect).
    const r = Math.hypot(b.i, b.j)
    if (!full) {
      const half = Math.hypot(b.to[0] - x0, b.to[1] - y0) / 2
      if (r - Math.sqrt(Math.max(0, r * r - half * half)) <= (res / u.perMm) * ARC_FLAT_STEPS)
        return this.move('G1', b.to, b.role, b.feed)
    }
    if (r > ARC_HUGE_RADIUS) {
      const z0 = this.pos[2] ?? b.to[2]
      const total = full
        ? (b.cw ? -2 : 2) * Math.PI
        : sweep(x0 - cx, y0 - cy, b.to[0] - cx, b.to[1] - cy, b.cw)
      const n = Math.max(
        1,
        Math.ceil(Math.abs(total) / (2 * Math.acos(1 - ARC_HUGE_TOLERANCE / r))),
      )
      const a0 = Math.atan2(y0 - cy, x0 - cx)
      for (let k = 1; k < n; k++) {
        const a = a0 + (total * k) / n
        this.move(
          'G1',
          [cx + r * Math.cos(a), cy + r * Math.sin(a), z0 + ((b.to[2] - z0) * k) / n],
          b.role,
          b.feed,
        )
      }
      return this.move('G1', b.to, b.role, b.feed)
    }
    // I/J: center − written start, rounded. GRBL checks that the end lies on that circle
    // (error:33 beyond 0.005 mm and 0.1 %); at 4 inch decimals and small radii rounding can
    // miss that, so the post then takes the neighbouring I/J (± one step) closest to the end.
    const toMm = 1 / u.perMm
    const fit = (i: string, j: string) => {
      const ci = sx + Number(i)
      const cj = sy + Number(j)
      const r0 = Math.hypot(sx - ci, sy - cj) * toMm
      const delta = Math.abs(Math.hypot(ex - ci, ey - cj) * toMm - r0)
      const ok = !(delta > ARC_RADIUS_ERROR && (delta > 0.5 || delta > ARC_RADIUS_ERROR_REL * r0))
      return { i, j, ci, cj, r0, delta, ok }
    }
    const i0 = cx * u.perMm - sx
    const j0 = cy * u.perMm - sy
    let best = fit(formatNumber(i0, u.decimals), formatNumber(j0, u.decimals))
    if (!best.ok)
      for (const di of [-1, 0, 1])
        for (const dj of [-1, 0, 1]) {
          const c = fit(
            formatNumber(Number(best.i) + di * res, u.decimals),
            formatNumber(Number(best.j) + dj * res, u.decimals),
          )
          if (c.delta < best.delta) best = c
        }
    const { i, j, ci, cj, r0 } = best
    if (!best.ok) {
      this.issues.push({
        path: ['blocks', k],
        message: `arc ends ${best.delta} mm off its radius`,
        rule: 'arcRadius',
      })
      return this.skip(b.to)
    }
    if (!full) {
      const want = sweep(x0 - cx, y0 - cy, b.to[0] - cx, b.to[1] - cy, b.cw)
      const got = sweep(sx - ci, sy - cj, ex - ci, ey - cj, b.cw)
      if (Math.abs(want - got) * r0 > ARC_SWEEP_TOLERANCE + ARC_SWEEP_STEPS * res * toMm) {
        this.issues.push({
          path: ['blocks', k],
          message: 'arc sweep changes when written',
          rule: 'arcSweep',
        })
        return this.skip(b.to)
      }
    }
    // An arc needs an axis word in the plane (GRBL error:32): full circles write X and Y.
    this.emit(b.cw ? 'G2' : 'G3', b.to, [full, full, false], [`I${i}`, `J${j}`], b.role, b.feed)
  }

  /**
   * Writes a motion line: the motion code if it changed, the axis words that changed (or are
   * forced), `ij`, and F if it changed. Drops the line when no axis word is left (F stays
   * pending, as it is compared with the last written F). While the laser is the head (DF234 LZ4)
   * a feed writes its power and a rapid `S0`, each when it changed.
   */
  private emit(
    code: Motion,
    to: readonly (number | undefined)[],
    force: readonly boolean[],
    ij: readonly string[],
    role: MoveRole,
    feed?: number,
    power?: number,
  ): void {
    const words: string[] = []
    const next = [...this.text]
    AXES.forEach((a, k) => {
      const v = to[k]
      if (v === undefined) return
      const t = this.coord(k === 2 ? v - this.level : v)
      if (t !== this.text[k] || force[k]) words.push(`${a}${t}`)
      next[k] = t
    })
    // A dropped line still moves the float position (arc offsets are relative to it).
    if (words.length > 0) {
      const f = feed === undefined ? undefined : formatNumber(feed * this.units.perMm, 1)
      const fw = f === undefined || f === this.feed ? [] : [`F${f}`]
      const head = code === this.motion ? [] : [code]
      const s =
        this.power === undefined ? undefined : formatNumber(code === 'G0' ? 0 : (power ?? 0), 0)
      const sw = s === this.power ? [] : [`S${s}`]
      if (s !== undefined) this.power = s
      this.out([...head, ...words, ...ij, ...fw, ...sw].join(' '), role)
      this.motion = code
      if (f !== undefined) this.feed = f
    }
    AXES.forEach((_, k) => {
      const v = to[k]
      if (v === undefined) return
      this.text[k] = next[k]
      this.pos[k] = v
    })
  }

  /** After a failed block: continue from its end, so later blocks are checked on their own. */
  private skip(to: Vec3): void {
    to.forEach((v, k) => {
      this.pos[k] = v
      this.text[k] = this.coord(k === 2 ? v - this.level : v)
    })
  }

  /** `stickout 27 mm`: the tool's stickout in the plan (DF945); undefined: not known. */
  private stickout(tool: ProgramTool): string | undefined {
    return tool.stickout === undefined
      ? undefined
      : stickoutText(
          {
            stickout: tool.stickout,
            ...(tool.stickoutExact === undefined ? {} : { exact: tool.stickoutExact }),
          },
          this.p.units,
        )
  }

  /** A length (mm) in text units. */
  /**
   * A tapered ball end mill's tip and angle after its type word (docs/modes/tapered-ball-nose.md#g-code):
   * ` R0.25 3.6 deg` (the ball's radius in program units; `°` is not ASCII). Empty for other types.
   */
  private taper(tool: ProgramTool): string {
    if (tool.type !== 'taperedBallEndMill' || tool.tipDiameter === undefined) return ''
    const angle = tool.taperAngle === undefined ? '' : ` ${formatNumber(tool.taperAngle, 2)} deg`
    return ` R${this.coord(tool.tipDiameter / 2)}${angle}`
  }

  private coord(mm: number): string {
    return formatNumber(mm * this.units.perMm, this.units.decimals)
  }

  private comment(text: string): void {
    this.out(commentLine(text))
  }

  /** Writes a line with its line-map entry: the block being written (`at`) and `role`. */
  private out(line: string, role?: MoveRole): void {
    this.lines.push(line)
    this.blockOf.push(this.at)
    this.roleOf.push(role === undefined ? NO_ROLE : roleCode(role))
  }

  /** `(text)` then `M0 ;text`: the message before the pause and on it (DF63). */
  private pause(text: string): void {
    this.comment(text)
    this.out(pauseLine(text))
  }
}

/**
 * DF996: the up face on a pause, named while a faced surface lies beside it; else undefined. DF1692:
 * "if uncut", since the program cannot know what else cut the clamped piece.
 */
const stockTopName = ({ stockTop }: ProgramZRef): string | undefined =>
  stockTop === undefined ? undefined : stockTop.uncut === true ? 'stock top if uncut' : 'stock top'

/** DF1592: the pause's line for a surface the workholding leaves no spot on. */
const noSpot = (on: string): string => `Touch off Z: the workholding leaves no free place on ${on}`

/** SF1: the header's line of a program with a `G53` lift. */
export const HOME_FIRST_TEXT = 'Home the machine first: the stops lift in machine coordinates'

/** Whether a program line moves in machine coordinates. */
export const usesMachineCoordinates = (line: string): boolean => line.startsWith('G53 ')

/** What a tilted setup's plane is measured from (DF1562). */
const HIGHEST = "below the stock's highest point"

/** The shortest rest of a tool's name on an `M0` line that still names its surface (bytes). */
const MIN_NAME = 6

/** Signed sweep (CCW > 0) from vector a to vector b around the center, GRBL's convention. */
function sweep(ax: number, ay: number, bx: number, by: number, cw: boolean): number {
  let t = Math.atan2(ax * by - ay * bx, ax * bx + ay * by)
  const EPS = 5e-7 // ARC_ANGULAR_TRAVEL_EPSILON
  if (cw) {
    if (t >= -EPS) t -= 2 * Math.PI
  } else if (t <= EPS) t += 2 * Math.PI
  return t
}
