/**
 * What a toolpath cuts, as a short key (hardening DF1121): the geometry of the moves that take
 * metal (cuts, plunges, ramps, lead-ins, drilled holes), at the program's resolution. Not in it:
 * travel, links and lead-outs, feeds, speeds, pecks and names. Equal cuts have the same key in
 * every process and on every machine.
 * Doc: docs/modes/run-operations.md#the-toolpath-that-ran-hardening-df1121
 *
 * Pure, headless.
 */
import { hashJson } from '../plan/snapshot'
import type { MoveRole, Toolpath } from './model'

const CUTS: ReadonlySet<MoveRole> = new Set(['cut', 'drill', 'plunge', 'ramp', 'leadIn'])

/** Steps per mm: three decimals, as programs are written in mm. */
const STEPS = 1000
/** Moves a value off the middle between two steps, where the last bit of a double would decide. */
const OFF_TIES = 1e-4

const at = (v: number): number => Math.round(v * STEPS + OFF_TIES)
const point = (p: readonly number[]): string => p.map(at).join(' ')

const known = new WeakMap<Toolpath, string>()

/** The key of what `toolpath` cuts. */
export function cutPath(toolpath: Toolpath): string {
  let key = known.get(toolpath)
  if (key === undefined) {
    key = hashJson(cutText(toolpath))
    known.set(toolpath, key)
  }
  return key
}

/** Each stretch of cutting moves from its start: `S` start, `L` line, `A` arc, `D` drilled hole. */
function cutText(toolpath: Toolpath): string {
  const out: string[] = []
  // where the tool is, and where the stretch written last ended
  let from: string | undefined
  let written: string | undefined
  for (const pass of toolpath.passes)
    for (const m of pass.moves) {
      if (m.kind === 'dwell') continue
      if (m.kind === 'drill') {
        out.push(`D${point([...m.at, m.bottom])}`)
        from = point([...m.at, m.retract])
        written = undefined
        continue
      }
      const to = point(m.to)
      if (m.kind !== 'rapid' && CUTS.has(m.role)) {
        if (from !== undefined && from !== written) out.push(`S${from}`)
        out.push(m.kind === 'line' ? `L${to}` : `A${to} ${point(m.center)} ${m.cw ? 'cw' : 'ccw'}`)
        written = to
      }
      from = to
    }
  return out.join('\n')
}

/** A served toolpath whose air was trimmed, to the key of what was generated. */
const untrimmed = new WeakMap<Toolpath, string>()

/** Remembers of a `served` toolpath what the generator made, before its air was trimmed (SM-13). */
export function keepGeneratedPath(served: Toolpath, generated: Toolpath): void {
  // (feeds capped alone change no cut)
  if (served.trimmed !== undefined) untrimmed.set(served, cutPath(generated))
}

/** `cutPath` of what the generator made of a served toolpath, before the trim. */
export const generatedCutPath = (served: Toolpath): string =>
  untrimmed.get(served) ?? cutPath(served)
