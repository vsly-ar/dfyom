/**
 * The files of a program with laser work for senders that do not know DFYOM's head change
 * (DF234 LZ6): they would ignore the marker and run the laser's part with the spindle turning. So
 * a saved export is two programs, the milling and the laser's, and the laser's header names the
 * settings to send by hand before and after it (a `$` line never stands in a program).
 * Pure. Doc: docs/architecture/grbl.md#split-files
 */
import { Err, fail, Ok, type AppResult } from '../../shared/result'
import type { Laser } from '../library/laser'
import type { Machine } from '../library/machine'
import { machineSettings } from '../run/grbl/emulator/settings'
import { settingLine } from '../run/grbl/settings-write'
import { headSettingLines } from '../run/laser-switch'
import {
  programStats,
  TOOL_OUT_PAUSE,
  toolChangeLift,
  type ExportInput,
  type ProgramStats,
} from './export'
import { MODULE_ON_TEXT } from './grbl/head-change'
import { postGrblMapped, type PostOptions } from './grbl/post'
import type { MachiningProgram } from './program'

/** One program of its own, as `plan.export` writes it. */
export interface SplitFile {
  readonly lines: readonly string[]
  readonly text: string
  readonly stats: ProgramStats
}

export interface LaserSplit {
  /** Absent: the setup mills nothing (DF831), the laser's file is the only one. */
  readonly milling?: SplitFile
  readonly laser: SplitFile & {
    /** The setting lines to send before and after the file, in their order. */
    readonly before: readonly string[]
    readonly after: readonly string[]
  }
}

/** The settings a laser file needs, and the spindle's after it. */
export function laserFileSettings(
  laser: Laser,
  machine: Machine,
): { before: string[]; after: string[] } {
  const spindle = machine.spindle.control === 'gcode' ? machineSettings(machine) : {}
  return {
    before: headSettingLines({
      '30': laser.control.maxS.canonical,
      '31': laser.control.minS.canonical,
      '32': 1,
    }),
    // (a manual spindle's range is not the machine's to say: the header asks to note it)
    after: [
      ...[30, 31].flatMap((n) =>
        spindle[n] === undefined ? [] : [settingLine({ n, value: spindle[n] })],
      ),
      // last: a controller left half way still says laser mode, and no spindle run starts on it
      settingLine({ n: 32, value: 0 }),
    ],
  }
}

/** `program` (written from `input`) as its two files; undefined when it has no head change. */
export function splitAtLaser(
  input: ExportInput,
  program: MachiningProgram,
  machine: Machine,
  opts: PostOptions,
): AppResult<LaserSplit | undefined> {
  const at = program.blocks.findIndex((b) => b.kind === 'head')
  if (at < 0) return Ok(undefined)
  const back = program.blocks.findIndex((b, k) => k > at && b.kind === 'head')
  if (machine.laser.isNone() || back < 0 || back !== program.blocks.length - 1)
    return fail('model.invariant', 'the laser is not the last part of the program', {
      where: 'splitAtLaser',
      issues: [{ path: ['blocks', at], rule: 'headOrder', message: 'cannot be split here' }],
    })
  const settings = laserFileSettings(machine.laser.unwrap(), machine)
  // the stops to take the tool out and to mount the module are the laser file's first
  // instructions instead
  const stopAt = (k: number, text: string) => {
    const b = program.blocks[k]
    return b?.kind === 'pause' && b.text === text
  }
  const moduleOn = stopAt(at - 1, MODULE_ON_TEXT)
  const before = moduleOn ? at - 1 : at
  const toolOut = stopAt(before - 1, TOOL_OUT_PAUSE)
  const last = program.blocks.findLast((b) => b.kind === 'toolChange')
  const zRef = last?.kind === 'toolChange' ? last.zRef : undefined
  const file = (p: MachiningProgram): AppResult<SplitFile> =>
    postGrblMapped(p, opts).map(({ lines }) => ({
      lines,
      text: `${lines.join('\n')}\n`,
      stats: programStats(p, machine, opts, toolChangeLift(input, p, machine)),
    }))
  // DF831: nothing milled: no milling file, the laser's says which tool takes Z0
  const zero = input.operations.length === 0 ? input.laser?.zero : undefined
  const milling: AppResult<SplitFile | undefined> =
    zero === undefined
      ? file({
          ...program,
          blocks: program.blocks.slice(0, toolOut ? before - 1 : before),
        })
      : Ok(undefined)
  if (milling.isErr()) return Err(milling.unwrapErr())
  const first = milling.unwrap()
  return file({
    ...program,
    blocks: program.blocks.slice(at, back),
    laserFile: {
      ...settings,
      toolOut,
      ...(moduleOn ? { moduleOn } : {}),
      // Z0 stays where the last tool took it: the file's heights count from there
      ...(zRef === undefined ? {} : { zRef }),
      ...(zero === undefined
        ? {}
        : { zero: zero === 'leg' ? 'leg' : { name: zero.name, stickout: input.laser!.stickout } }),
    },
  }).map((l) => ({
    ...(first === undefined ? {} : { milling: first }),
    laser: { ...l, ...settings },
  }))
}
