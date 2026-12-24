// The plan of the DF1374 tests: a pocket with a roughing pass over three tiles, and a second one.
// Doc: docs/modes/tiling.md#ui
import { rect, skinSheet, type SkinSheet } from './skin.fixture'
import { addMachine, addVBit } from './tiling-oracle.testing'

const mill = { overallLength: '60 mm', fluteCount: '2', toolMaterial: 'carbide' }

export interface TilePanel {
  readonly s: SkinSheet
  readonly planId: string
  readonly setups: () => ReturnType<SkinSheet['plan']>['setups']
}

/** Two pockets in the sheet, the first roughed with a Ø 12; `tiled`: on a machine of 120 mm travel. */
export async function tilePanel(tiled: boolean): Promise<TilePanel> {
  const s = await skinSheet({ stock: { thickness: '12 mm' } })
  await addVBit(s)
  const { id: tool } = (await s.run('library.tool.add', {
    values: {
      ...mill,
      name: 'Big 12',
      type: 'flatEndMill',
      diameter: '12 mm',
      fluteLength: '20 mm',
    },
  })) as { id: string }
  await s.run('library.tool.add', {
    values: {
      ...mill,
      name: 'Ball 6',
      type: 'ballEndMill',
      diameter: '6 mm',
      fluteLength: '20 mm',
    },
  })
  for (const y of [45, 95])
    await s.run('design.pocket.add', {
      partId: s.partId,
      shape: { ...rect([100, y], 160, 30), cornerRadius: '6.5 mm' },
      depth: '3 mm',
    })
  const planId = await s.planIt({
    machineLibraryItemId: await addMachine(s, { x: tiled ? '120' : '400', y: '300' }),
  })
  const setups = () => s.plan(planId).setups
  if (tiled)
    await s.run('plan.setup.update', {
      planId,
      setupId: setups()[0]!.id,
      tiling: { overlap: '50 mm' },
    })
  await s.run('plan.operation.update', {
    planId,
    planOperationId: setups()[0]!.operations[0]!.id,
    passes: [{ type: 'rough', tool }, { type: 'raster' }],
  })
  return { s, planId, setups }
}
