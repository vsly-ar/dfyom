// "Size stock to model" as two calls of one gesture: the stock to the placed model plus the
// default margin, then the model fitted centred. The Reference panel's button and, in an empty
// part, Recreate operations… after a wrong unit or way up (DF1615).
// Doc: docs/modes/reference-model.md#stock-to-model
import { modelStockMargin, stockToPlaced } from '../../../../core/design/model-stock'
import type { Box } from '../../../../core/design/stl'
import type { UnitSystem } from '../../../../core/project/document'
import { lengthSource as displayLength } from '../../messages/dfm'
import type { useCommand } from './useDesign'

type Call = ReturnType<typeof useCommand>

/** Sends both; the second's reply, or the first's when it is refused. */
export async function sizeStockToModel(
  call: Call,
  p: {
    readonly partId: string
    readonly referenceId: string
    readonly units: UnitSystem
    readonly placed: Box
    /** The smallest flat end mill (mm), if the library has one. */
    readonly mill: number | undefined
    /** A board at least this thick is kept (mm). */
    readonly thickness: number
  },
  gesture: string,
): ReturnType<Call> {
  const to = stockToPlaced(p.placed, modelStockMargin(p.mill, p.units), p.thickness)
  const len = (mm: number) => displayLength(mm, p.units, 'up')
  const sized = await call(
    'design.part.update',
    {
      partId: p.partId,
      stock: {
        length: len(to.stock.length),
        width: len(to.stock.width),
        thickness: len(to.stock.thickness),
      },
    },
    { gesture },
  )
  if (!sized.ok) return sized
  return call(
    'design.reference.update',
    {
      partId: p.partId,
      referenceId: p.referenceId,
      fit: { anchor: { u: 'centre', v: 'centre' }, z: to.z },
    },
    { gesture },
  )
}
