/**
 * The tool in the spindle (hardening DF712): which tool the operator last confirmed at a tool
 * change, so a run whose first tool is another one, or whose tool is not known, waits at it. A
 * real machine's is kept on disk (`SpindleToolPort`) and survives a restart; the virtual
 * machine's lives in memory and never mixes with it. One record only, of the machine used last:
 * a second machine, or the same one under another library entry, reads as not known.
 * Doc: docs/modes/run.md#the-tool-in-the-spindle-hardening-df712
 */
import { z } from 'zod'
import type { SnapshotDTO } from '../library/snapshot'
import { hashJson } from '../plan/snapshot'
import type { UsbIdentity } from './journal'

export const SpindleToolSchema = z.object({
  key: z.string().min(1).max(400),
  name: z.string().max(500),
})
export type SpindleTool = Readonly<z.output<typeof SpindleToolSchema>>

/** The machine a record belongs to: its library machine (else its values) and the cable. */
export const SpindleMachineSchema = z.object({
  id: z.string().min(1).max(250),
  /** The controller's USB serial number; else (many have none) the port it is on. */
  link: z.string().min(1).max(4200),
})
export type SpindleMachine = Readonly<z.output<typeof SpindleMachineSchema>>

export const SPINDLE_RECORD_FORMAT = 1

export const SpindleRecordSchema = z.object({
  format: z.literal(SPINDLE_RECORD_FORMAT),
  machine: SpindleMachineSchema,
  /** Absent: not known (a tool change began and was not confirmed, or a program names no tool). */
  tool: SpindleToolSchema.exactOptional(),
  /**
   * Hardening DF1232: a quick or calibration cut ran since the last cut of a plan or file: the
   * tool is known, but its Z zero need not be that cut's (`keepTool` is refused).
   */
  cutSince: z.literal(true).exactOptional(),
  /** ISO time of the change. */
  at: z.string().max(40),
})
export type SpindleRecord = Readonly<z.output<typeof SpindleRecordSchema>>

/**
 * Main's store of the record (src/main/persistence/spindle-tool.ts). `recall` at every connection
 * to a real machine, before anything moves: the record if it still counts (undefined: none,
 * unreadable, or another copy of the app may have used a machine since, DF1536), and it tells the
 * other copies that this one uses the machine now. Neither throws; `save` never blocks a run, the
 * latest record wins, and one that cannot be written removes the old one.
 */
export interface SpindleToolPort {
  recall(): Promise<SpindleRecord | undefined>
  save(record: SpindleRecord): void
}

/** The status' view: `tool` absent = not known; `cutSince` as in the record. */
export const ToolInSpindleSchema = z.object({
  tool: SpindleToolSchema.exactOptional(),
  cutSince: z.literal(true).exactOptional(),
})
export type ToolInSpindle = z.output<typeof ToolInSpindleSchema>

export function spindleMachine(c: {
  readonly machineKey: string
  readonly libraryMachineId?: string | undefined
  readonly port?: { readonly path: string } | undefined
  readonly usb?: UsbIdentity | undefined
}): SpindleMachine {
  const serial = c.usb?.serialNumber
  return {
    id:
      c.libraryMachineId === undefined ? `values:${c.machineKey}` : `library:${c.libraryMachineId}`,
    link: serial === undefined || serial === '' ? `port:${c.port?.path ?? '?'}` : `usb:${serial}`,
  }
}

/** The record's tool for this machine: not known for another one or without a record. */
export function toolOn(record: SpindleRecord | undefined, m: SpindleMachine): ToolInSpindle {
  return record?.tool !== undefined && record.machine.id === m.id && record.machine.link === m.link
    ? { tool: record.tool, ...(record.cutSince === true ? { cutSince: true as const } : {}) }
    : {}
}

/** Identity of the tool itself: its library item and the plan copy's values. */
const copyKey = (s: Pick<SnapshotDTO, 'libraryItemId' | 'values'>): string =>
  hashJson({ item: s.libraryItemId ?? null, values: s.values })

/**
 * Identity of a tool as it sits in the spindle: the plan's tool copy (a tool changed in the
 * library and copied again is another one) and the stickouts it was set to (mm).
 */
export function spindleToolKey(
  snapshot: Pick<SnapshotDTO, 'libraryItemId' | 'values'>,
  stickouts: readonly number[],
): string {
  const set = [...new Set(stickouts.map((v) => Math.round(v * 1000) / 1000))].sort((a, b) => a - b)
  return `${copyKey(snapshot)}@${set.join(',')}`
}

/** The stickout in a `spindleToolKey` (mm); undefined: none, or runs with different ones. */
export function toolStickout(key: string): number | undefined {
  const set = key.slice(key.lastIndexOf('@') + 1)
  return key.includes('@') && /^\d+(\.\d+)?$/.test(set) ? Number(set) : undefined
}

/** Whether the spindle holds this tool copy, whatever its stickout. */
export function holdsCopy(
  spindle: ToolInSpindle,
  snapshot: Pick<SnapshotDTO, 'libraryItemId' | 'values'>,
): boolean {
  return spindle.tool?.key.startsWith(`${copyKey(snapshot)}@`) === true
}

/**
 * Whether a program may start with its first tool taken as in the spindle. `spindle` undefined:
 * nothing is recorded and nothing needs to be (the virtual machine before its first run).
 */
export function holdsTool(spindle: ToolInSpindle | undefined, key: string | undefined): boolean {
  return spindle === undefined || (key !== undefined && spindle.tool?.key === key)
}
