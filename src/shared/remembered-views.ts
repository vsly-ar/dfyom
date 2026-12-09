// What a project window remembers in app-state.json without a setting (never in the project file,
// no schemaVersion): the mode and plan a project was left in (DF362) and the serial port a library
// machine was last connected on (DF363). Main checks both on the way in.
// Doc: docs/conventions/ui.md#remembered-window-state-and-dialog-folders
import { z } from 'zod'
import { APP_MODES } from '../core/modes'

/** DF362: where a project file was left: its mode, plan and the plan's selection (setup or operation). */
export const ProjectViewSchema = z.object({
  mode: z.enum(APP_MODES),
  planId: z.string().min(1).max(200).exactOptional(),
  /** The plan mode's selection: a setup or plan operation id. */
  selection: z.string().min(1).max(200).exactOptional(),
})
export type ProjectView = Readonly<z.output<typeof ProjectViewSchema>>

/**
 * DF363: the serial port a library machine was last connected on, with its baud and USB identity
 * (a port renamed by the OS, `/dev/cu.usbmodem1101` → `…1201`, is found again by serial number).
 */
export const RememberedPortSchema = z.object({
  path: z.string().min(1).max(500),
  baud: z.number().int().positive().max(10_000_000),
  serialNumber: z.string().max(200).exactOptional(),
  vendorId: z.string().max(20).exactOptional(),
  productId: z.string().max(20).exactOptional(),
})
export type RememberedPort = Readonly<z.output<typeof RememberedPortSchema>>
