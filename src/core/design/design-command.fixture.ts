/**
 * The two realistic parts of the design command budget (docs/architecture/shapes.md#design-commands-p5),
 * for design-command.perf.ts and speed.test.ts: the v0.4 exit lid and a part with 100 clones.
 */
import { createInProcessWorkers, memoryFiles } from '../commands/jobs'
import type { Vec2 } from '../geometry/model'
import type { Region2dPort } from '../geometry/2d/port'
import { designSetup, type DesignSetup } from './design.fixture'
import { ENCLOSURE_SECTIONS_SVG } from './enclosure-sections.testing'
import {
  BOLT_CIRCLE,
  CUTOUT,
  LID_PROFILE,
  LID_STOCK,
  LID_TOOLS,
  onBoard,
  SCREWS,
  VENTS,
} from './enclosure-lid.testing'

const SVG = '/drawings/enclosure-sections.svg'

export const at = (p: Vec2): [string, string] => onBoard(p).map((c) => `${c}`) as [string, string]

/** The lid as the X1 flow designs it (exit-criteria.v04.fixture.ts), before the M3 → M4 edit. */
export async function lid(
  region2d: Region2dPort,
): Promise<{ s: DesignSetup; cutout: string; bolt: string }> {
  const s = await designSetup({
    stock: {
      name: 'Birch plywood 6',
      shape: 'block',
      length: `${LID_STOCK.length}`,
      width: `${LID_STOCK.width}`,
      thickness: `${LID_STOCK.thickness}`,
      material: { name: 'Birch plywood', class: LID_STOCK.materialClass },
    },
    services: {
      region2d,
      workers: createInProcessWorkers({ files: memoryFiles(new Map([[SVG, svgBytes()]])) }),
    },
  })
  await addTools(s)
  const partId = s.partId
  const run = <T>(name: string, args: object) => s.run(name, { partId, ...args }) as Promise<T>
  await run('design.shape.import', { path: SVG })
  await run('design.shape.remove', { shapeId: 'shape2' })
  await run('design.profile.add', {
    shape: { kind: 'named', shapeId: 'shape1', center: ['127.5', '100'] },
    side: LID_PROFILE.side,
    slotWidth: `${LID_PROFILE.slotWidth}`,
    tabs: {
      count: `${LID_PROFILE.tabs.count}`,
      width: `${LID_PROFILE.tabs.width}`,
      thickness: `${LID_PROFILE.tabs.thickness}`,
    },
  })
  const screw = await run<{ featureId: string }>('design.hole.add', {
    center: at(SCREWS.source),
    type: SCREWS.type,
    fastener: SCREWS.fastener,
    fit: SCREWS.fit,
  })
  const grid = SCREWS.grid
  await run('design.clones.add', {
    source: { featureId: screw.featureId },
    rows: [
      {
        kind: 'grid',
        cols: grid.columns,
        rows: grid.rows,
        du: `${grid.spacing[0]}`,
        dv: `${grid.spacing[1]}`,
      },
    ],
  })
  const cutout = await run<{ operationId: string }>('design.profile.add', {
    shape: { kind: 'circle', center: at(CUTOUT.centre), diameter: `${CUTOUT.diameter}` },
    side: 'inside',
    slotWidth: `${CUTOUT.diameter / 2}`,
    tabs: { count: '0' },
  })
  await run('design.chamfer.add', {
    edgeOf: cutout.operationId,
    width: `${CUTOUT.chamferWidth}`,
  })
  const bolt = await run<{ featureId: string }>('design.hole.add', {
    center: at(BOLT_CIRCLE.source),
    type: BOLT_CIRCLE.type,
    fastener: BOLT_CIRCLE.fastener,
    fit: BOLT_CIRCLE.fit,
  })
  const a = BOLT_CIRCLE.arc
  await run('design.clones.add', {
    source: { featureId: bolt.featureId },
    rows: [
      {
        kind: 'arc',
        radius: `${a.radius}`,
        angle: `${a.angle}`,
        arc: `${a.sweep}`,
        step: `${a.step}`,
      },
    ],
  })
  const slot = await run<{ shapeId: string }>('design.shape.add', {
    name: 'Vent slot',
    items: [
      {
        kind: 'obround',
        center: ['0', '0'],
        length: `${VENTS.length}`,
        width: `${VENTS.width}`,
      },
    ],
  })
  const vent = await run<{ operationId: string }>('design.profile.add', {
    shape: { kind: 'named', shapeId: slot.shapeId, center: at(VENTS.source) },
    side: 'inside',
    slotWidth: `${LID_TOOLS.mill.diameter}`,
    tabs: { count: '0' },
  })
  await run('design.clones.add', {
    source: { operationIds: [vent.operationId] },
    rows: [
      {
        kind: 'offset',
        count: VENTS.offset.count,
        du: `${VENTS.offset.step[0]}`,
        dv: `${VENTS.offset.step[1]}`,
        skip: [3],
      },
    ],
  })
  // the tool choice on Apply, as the flow's auto-apply makes it
  await s.run('project.apply', {})
  return { s, cutout: cutout.operationId, bolt: bolt.featureId }
}

/** The lid's library tools (LID_TOOLS; exit-criteria.v04.fixture.ts adds them with presets). */
async function addTools(s: DesignSetup): Promise<void> {
  const common = {
    fluteLength: '12',
    overallLength: '50',
    fluteCount: '2',
    toolMaterial: 'carbide',
  }
  const { profile, mill, chamfer } = LID_TOOLS
  for (const t of [profile, mill])
    await s.run('library.tool.add', {
      values: { ...common, name: t.name, type: t.type, diameter: `${t.diameter}` },
    })
  await s.run('library.tool.add', {
    values: {
      ...common,
      name: chamfer.name,
      type: chamfer.type,
      diameter: `${chamfer.diameter}`,
      angle: `${chamfer.angle}`,
    },
  })
}

function svgBytes(): Uint8Array {
  interface NodeProcess {
    getBuiltinModule(id: 'node:fs'): { readFileSync(path: URL): Uint8Array }
  }
  const fs = (globalThis as unknown as { process: NodeProcess }).process.getBuiltinModule('node:fs')
  return new Uint8Array(fs.readFileSync(ENCLOSURE_SECTIONS_SVG))
}

/**
 * A counterbored M4 hole, a Clones grid of 10 × 10 (the v0.4 limit, 100 instances, 200
 * operations) and a pocket after it, on a 400 × 400 × 20 block.
 */
export async function clonesHeavy(
  region2d: Region2dPort,
): Promise<{ s: DesignSetup; pocket: string; hole: string }> {
  const s = await designSetup({
    stock: {
      name: 'Block',
      shape: 'block',
      length: '400',
      width: '400',
      thickness: '20',
      material: { name: '6061-T6', class: 'aluminum' },
    },
    services: { region2d },
  })
  await addTools(s)
  const partId = s.partId
  const run = <T>(name: string, args: object) => s.run(name, { partId, ...args }) as Promise<T>
  await run('design.facing.add', { depth: '0.5' })
  const hole = await run<{ featureId: string }>('design.hole.add', {
    center: ['20', '20'],
    type: 'counterbore',
    fastener: 'M4',
  })
  await run('design.clones.add', {
    source: { featureId: hole.featureId },
    rows: [{ kind: 'grid', cols: 10, rows: 10, du: '20', dv: '20' }],
  })
  const pocket = await run<{ operationId: string }>('design.pocket.add', {
    shape: { kind: 'rectangle', center: ['320', '320'], length: '40', width: '30' },
    depth: '3',
  })
  await s.run('project.apply', {})
  return { s, pocket: pocket.operationId, hole: hole.featureId }
}
