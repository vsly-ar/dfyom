/**
 * Fields that earlier versions wrote and the schemas no longer have. The reader refuses what it
 * does not know as newer (`readKnown`), so a field removed from a schema is listed here with its
 * path; it is dropped on reading, as an unlisted one always was. Design roughing has its own
 * conversion (roughing-drop.ts). How they were found:
 * docs/architecture/file-versions.md#how-it-is-read
 */

/**
 * One step per dot: a field, `*` for every element of a list or table, `kind=x` to go on only in
 * a record of that kind. The last is the retired field.
 */
type RetiredPath = string

/** `plannerBlocks`, `rxBufferBytes`: DF1051 kept the controller's build in the values for a day. */
const MACHINE: readonly RetiredPath[] = ['probe.plateThickness', 'plannerBlocks', 'rxBufferBytes']
/** Before D45 a chamfer had the diameter of its hole. */
const PART: readonly RetiredPath[] = ['operations.*.kind=chamfer.diameter']
/** Before passes (PW4) a plan operation had one strategy of its own. */
const PLAN_OPERATION = ['strategy', 'overrides', 'locked', 'auto', 'presetName']

export const RETIRED = {
  parts: PART,
  snapshots: MACHINE.map((p) => `values.${p}`),
  plans: [
    ...PLAN_OPERATION.flatMap((f) => [`setups.*.operations.*.${f}`, `parked.*.operation.${f}`]),
    ...PART.flatMap((p) => [`design.part.${p}`, `design.taken.${p}`]),
    ...MACHINE.map((p) => `snapshots.*.values.${p}`),
  ],
  library: MACHINE,
  /** DF691 kept what is proven cut per setup for an hour, then per operation. */
  journal: ['operations.stands.*.setupId', 'operations.stands.*.planHash'],
} as const satisfies Record<string, readonly RetiredPath[]>

/** `raw` without the fields at `paths`; the same object when it holds none. */
export function dropRetired(raw: unknown, paths: readonly RetiredPath[]): unknown {
  return paths.reduce((v, p) => without(v, p.split('.')), raw)
}

function without(raw: unknown, path: readonly string[]): unknown {
  const [step, ...rest] = path
  if (step === undefined || typeof raw !== 'object' || raw === null) return raw
  if (step.startsWith('kind='))
    return (raw as { kind?: unknown }).kind === step.slice('kind='.length)
      ? without(raw, rest)
      : raw
  if (step === '*' && Array.isArray(raw)) {
    const next = raw.map((v) => without(v, rest))
    return next.some((v, i) => v !== raw[i]) ? next : raw
  }
  const record = raw as Record<string, unknown>
  if (step === '*')
    return Object.keys(record).reduce<unknown>((v, k) => without(v, [k, ...rest]), raw)
  if (!Object.hasOwn(record, step)) return raw
  if (rest.length === 0) {
    const { [step]: _, ...kept } = record
    return kept
  }
  const next = without(record[step], rest)
  return next === record[step] ? raw : { ...record, [step]: next }
}
