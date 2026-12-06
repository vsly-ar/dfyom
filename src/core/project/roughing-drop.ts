/**
 * PW8: Design no longer holds roughing (roughing is a Plan pass). A project saved before keeps
 * its design roughing in its part records: `roughingPass` and `leave` on pockets and profiles,
 * the `<id>_roughing` operations (`roughing: true`, a pattern's `roughing` role, a hole's
 * `hex_roughing`), a pattern's `roughing` and a hole's `hexRoughing`. They are dropped when the
 * project loads, with a notice; the project is then modified and nothing is written until the
 * user saves (the coordinator's decision, 2026-12-06). No migration, no schema version bump
 * (pre-alpha). Works on the raw records, before they are parsed.
 * Doc: docs/plans/proposal-plan-workbench.md#implementation-pw8
 */

/** A part whose design roughing was dropped on load. */
export interface RoughingDropped {
  readonly partId: string
  readonly name: string
}

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v)

/** A part record without its design roughing; undefined when it held none. */
function dropped(part: Record<string, unknown>): Record<string, unknown> | undefined {
  let changed = false
  const ops = Array.isArray(part['operations']) ? part['operations'] : []
  const kept: unknown[] = []
  for (const op of ops) {
    if (!isRecord(op)) {
      kept.push(op)
      continue
    }
    if (op['roughing'] === true) {
      changed = true
      continue
    }
    if ('roughingPass' in op || 'leave' in op || 'roughingOf' in op) {
      const { roughingPass: _p, leave: _l, roughingOf: _o, ...rest } = op
      kept.push(rest)
      changed = true
    } else kept.push(op)
  }
  const features = Array.isArray(part['features']) ? part['features'] : undefined
  const keptFeatures = features?.map((f) => {
    if (!isRecord(f) || (!('roughing' in f) && !('hexRoughing' in f))) return f
    const { roughing: _r, hexRoughing: _h, ...rest } = f
    changed = true
    return rest
  })
  if (!changed) return undefined
  return {
    ...part,
    operations: kept,
    ...(keptFeatures === undefined ? {} : { features: keptFeatures }),
  }
}

/** The part records without design roughing, and the parts that held some. */
export function dropDesignRoughing(parts: Readonly<Record<string, unknown>>): {
  readonly parts: Record<string, unknown>
  readonly dropped: readonly RoughingDropped[]
} {
  const out: Record<string, unknown> = { ...parts }
  const list: RoughingDropped[] = []
  for (const [id, part] of Object.entries(parts)) {
    if (!isRecord(part)) continue
    const next = dropped(part)
    if (next === undefined) continue
    out[id] = next
    list.push({ partId: id, name: typeof part['name'] === 'string' ? part['name'] : id })
  }
  return { parts: out, dropped: list }
}
