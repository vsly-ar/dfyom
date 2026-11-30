/**
 * The DXF import as a worker task (`dxf.import`, IM2): reads a local file through `ctl.files`,
 * decodes it (`decodeDxf`) and runs `importDxf`, so `design.shape.import`'s prepared input never
 * blocks the host thread and core reads no file itself. Doc: docs/modes/import.md#dxf-import
 */
import { z } from 'zod'
import { Err, tryAsync } from '../../../shared/result'
import type { WorkerTask } from '../../commands/jobs'
import { SvgImportReportSchema } from '../svg/task'
import { DXF_LIMITS } from './drawing'
import { importDxf, type DxfImport, type DxfImportReport, type DxfLayerSummary } from './import'
import { decodeDxf, dxfError } from './read'

const Vec = z.tuple([z.number(), z.number()])
const ElementSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('line'), a: Vec, b: Vec }),
  z.object({ kind: z.literal('arc'), a: Vec, b: Vec, centre: Vec, ccw: z.boolean() }),
])
const ChainSchema = z.object({ elements: z.array(ElementSchema) })
const BoundsSchema = z.object({ min: Vec, max: Vec })

/** The DXF's own report facts (beside the SVG report's). */
export const DxfReportExtraSchema = z.object({
  version: z.string(),
  release: z.string(),
  inserts: z.number(),
  joinTolerance: z.number(),
  fitPolylines: z.boolean(),
  fitTolerance: z.number(),
  polylines: z.object({
    runs: z.number(),
    segmentsIn: z.number(),
    elementsOut: z.number(),
    maxDeviation: z.number(),
  }),
  largestGap: z.number(),
  branches: z.number(),
  nearlyClosed: z.number(),
  texts: z.array(z.object({ layer: z.string(), text: z.string() })),
  hiddenLayers: z.array(z.string()),
})

export const DxfImportReportSchema = z.intersection(
  SvgImportReportSchema,
  z.object({ dxf: DxfReportExtraSchema }),
) as unknown as z.ZodType<DxfImportReport>

export const DxfLayerSummarySchema = z.object({
  name: z.string(),
  color: z.number(),
  hidden: z.boolean(),
  entities: z.number(),
  loops: z.number(),
  openPaths: z.number(),
  bounds: BoundsSchema.optional(),
  area: z.number(),
  shapes: z.array(z.number()),
}) as unknown as z.ZodType<DxfLayerSummary>

const DxfImportSchema = z.object({
  shapes: z.array(
    z.object({
      name: z.string(),
      layer: z.string(),
      source: z.object({ element: z.string() }),
      items: z.array(
        z.discriminatedUnion('kind', [
          z.object({ kind: z.literal('loop'), op: z.enum(['add', 'subtract']), loop: ChainSchema }),
          z.object({ kind: z.literal('path'), path: ChainSchema }),
        ]),
      ),
    }),
  ),
  layers: z.array(DxfLayerSummarySchema),
  report: DxfImportReportSchema,
}) as unknown as z.ZodType<DxfImport>

export interface DxfImportInput {
  readonly path: string
  readonly unit?: 'mm' | 'in' | undefined
  readonly split?: 'layer' | 'file' | 'loop' | undefined
  readonly joinTolerance?: number | undefined
  readonly fitPolylines?: boolean | undefined
  readonly fitTolerance?: number | undefined
  readonly layers?: readonly string[] | undefined
}

export const dxfImportTask: WorkerTask<DxfImportInput, DxfImport> = {
  name: 'dxf.import',
  lane: 'geometry',
  input: z.object({
    path: z.string().min(1),
    unit: z.enum(['mm', 'in']).optional(),
    split: z.enum(['layer', 'file', 'loop']).optional(),
    joinTolerance: z.number().optional(),
    fitPolylines: z.boolean().optional(),
    fitTolerance: z.number().optional(),
    layers: z.array(z.string()).optional(),
  }),
  output: DxfImportSchema,
  timeoutMs: 60_000,
  async run(input, ctl) {
    const { path } = input
    const opened = await ctl.files.open(path)
    if (opened.isErr()) return opened
    const { size, chunks } = opened.unwrap()
    if (size > DXF_LIMITS.maxBytes)
      return dxfError(
        'dxfLimit',
        `the drawing has more bytes than the limit (${DXF_LIMITS.maxBytes})`,
        {
          limit: DXF_LIMITS.maxBytes,
          actual: size,
        },
      )
    const read = await tryAsync(
      async (): Promise<Uint8Array> => {
        const bytes = new Uint8Array(size)
        let done = 0
        for await (const chunk of chunks) {
          // a file that grew while reading is cut at the size read first (within the limit)
          bytes.set(chunk.subarray(0, Math.max(0, size - done)), Math.min(done, size))
          done += chunk.length
        }
        return bytes.subarray(0, Math.min(done, size))
      },
      'persist.io',
      `reading ${path} failed`,
    )
    if (read.isErr()) return Err(read.unwrapErr().withContext('dxf.import'))
    return importDxf(decodeDxf(read.unwrap()), {
      ...(input.unit === undefined ? {} : { unit: input.unit }),
      ...(input.split === undefined ? {} : { split: input.split }),
      ...(input.joinTolerance === undefined ? {} : { joinTolerance: input.joinTolerance }),
      ...(input.fitPolylines === undefined ? {} : { fitPolylines: input.fitPolylines }),
      ...(input.fitTolerance === undefined ? {} : { fitTolerance: input.fitTolerance }),
      ...(input.layers === undefined ? {} : { layers: input.layers }),
    })
  },
}
