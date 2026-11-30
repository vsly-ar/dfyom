/**
 * DXF import core (v0.6 IM1–IM3): `importDxf(text, options)` → shapes, layers and the report.
 * Doc: docs/modes/import.md#dxf-import
 */
export {
  importDxf,
  DXF_DEFAULTS,
  type DxfImport,
  type DxfImportOptions,
  type DxfImportReport,
  type DxfLayerSummary,
  type DxfShape,
  type DxfSplit,
} from './import'
export { DXF_LIMITS, type DxfUnit } from './drawing'
export { decodeDxf } from './read'
