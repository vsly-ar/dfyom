/**
 * The speeds a machine's spindle takes from gCode (RV1, DF1205), rpm; undefined: it is switched and
 * set by hand. Doc: docs/modes/run-machine.md#spindle-while-jogging-rv1
 */
import type { MachineValuesDTO } from '../library/machine.dto'
import { Quantity } from '../quantity/quantity'
import type { QuantityDTO } from '../quantity/quantity.dto'

const speed = (dto: unknown): number | undefined => {
  const q = dto === undefined ? undefined : Quantity.fromDTO(dto as QuantityDTO)
  return q !== undefined && q.isOk() ? q.unwrap().canonical : undefined
}

export const spindleRange = (m: MachineValuesDTO): { min: number; max: number } | undefined =>
  m.spindle.control !== 'gcode'
    ? undefined
    : { min: speed(m.spindle.minSpeed) ?? 0, max: speed(m.spindle.maxSpeed) ?? 1_000_000 }
