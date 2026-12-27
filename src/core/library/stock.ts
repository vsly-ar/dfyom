/**
 * Stock: the material a part is cut from. v0.1 has one shape, the rectangular block.
 * Doc: docs/architecture/library.md#stock
 */
import { construct, invariants } from '../../shared/model'
import { None, Some, type AppResult, type Option } from '../../shared/result'
import type { Quantity } from '../quantity/quantity'
import {
  checkNameAndNotes,
  checkPositive,
  checkText,
  collectFields,
  NAME_MAX,
  optionalField,
  quantityFromDTO,
  toOption,
  type MaterialClass,
} from './item'
import {
  FLATNESS_UNKNOWN,
  type StockFlatness,
  type StockForm,
  type StockValuesDTO,
} from './stock.dto'

export interface StockMaterial {
  readonly name: string
  readonly class: MaterialClass
}

export interface StockProps {
  readonly name: string
  readonly notes: Option<string>
  readonly shape: 'block'
  /** The form picked for it; none: the suggested one (DF1531). */
  readonly form: Option<StockForm>
  readonly length: Quantity
  readonly width: Quantity
  readonly thickness: Quantity
  readonly material: StockMaterial
  /** How flat the raw top and bottom are; none: not known (DF1132). */
  readonly flatness: Option<StockFlatness>
}

/** DF1132: how far a raw face may be from flat: `off` mm, or more than that (`over`). */
export interface RawOff {
  readonly off: number
  readonly over?: true
}

/** From here on a raw face is no Z reference of choice (mm). */
const UNEVEN_FROM = 0.2
/** `uneven` is worse than the largest value (mm). */
const UNEVEN_OVER = 0.5

/**
 * DF1132: what an uneven stock's raw top or bottom may be off; undefined for a flat one and one
 * whose flatness is not known. Doc: docs/modes/z-reference.md#an-uneven-stock-df1132
 */
export function rawOff(stock: Pick<StockProps, 'flatness'>): RawOff | undefined {
  return stock.flatness.mapOr<RawOff | undefined>(undefined, (f) => {
    if (f === 'uneven') return { off: UNEVEN_OVER, over: true }
    const off = Number(f)
    return off < UNEVEN_FROM ? undefined : { off }
  })
}

/** Wood and sheet good are sold as strips, not as flat bar. */
const STRIP_CLASSES: readonly MaterialClass[] = ['softwood', 'hardwood', 'sheetGood']

/**
 * DF1531: the form a stock without one is shown and grouped by, from its sizes (mm, in any order)
 * and material class. Doc: docs/architecture/library.md#form-df1531
 */
export function suggestedForm(sizes: readonly number[], material: MaterialClass): StockForm {
  const [a = 0, b = 0, c = 0] = [...sizes].sort((x, y) => y - x)
  if (c > b / 2) return 'block'
  if (a >= 4 * b) return c < 3 || STRIP_CLASSES.includes(material) ? 'strip' : 'flatBar'
  return c < 6 || material === 'sheetGood' ? 'sheet' : 'plate'
}

export class Stock implements StockProps {
  readonly kind = 'stock'

  private constructor(
    readonly name: string,
    readonly notes: Option<string>,
    readonly shape: 'block',
    readonly form: Option<StockForm>,
    readonly length: Quantity,
    readonly width: Quantity,
    readonly thickness: Quantity,
    readonly material: StockMaterial,
    readonly flatness: Option<StockFlatness>,
  ) {
    invariants('Stock', (c) => {
      checkNameAndNotes(c, name, notes)
      checkPositive(c, ['length'], length, 'length')
      checkPositive(c, ['width'], width, 'length')
      checkPositive(c, ['thickness'], thickness, 'length')
      checkText(c, ['material', 'name'], material.name, 1, NAME_MAX)
    })
    Object.freeze(material)
    Object.freeze(this)
  }

  static create(p: StockProps): AppResult<Stock> {
    return construct(
      'Stock',
      () =>
        new Stock(
          p.name,
          p.notes,
          p.shape,
          p.form,
          p.length,
          p.width,
          p.thickness,
          { name: p.material.name, class: p.material.class },
          p.flatness,
        ),
    )
  }

  /** Load shape-checked values (`parseWith(StockValuesDtoSchema, …)` first). */
  static fromDTO(dto: StockValuesDTO): AppResult<Stock> {
    return collectFields({
      length: quantityFromDTO(dto.length, 'length'),
      width: quantityFromDTO(dto.width, 'width'),
      thickness: quantityFromDTO(dto.thickness, 'thickness'),
    }).andThen((q) =>
      Stock.create({
        name: dto.name,
        notes: toOption(dto.notes),
        shape: dto.shape,
        form: toOption(dto.form),
        material: dto.material,
        flatness:
          dto.flatness === undefined || dto.flatness === FLATNESS_UNKNOWN
            ? None
            : Some(dto.flatness),
        ...q,
      }),
    )
  }

  with(patch: Partial<StockProps>): AppResult<Stock> {
    return Stock.create({ ...this.props(), ...patch })
  }

  toDTO(): StockValuesDTO {
    // Quantity kinds are model invariants, so the kind-specific DTO type holds.
    return {
      kind: 'stock',
      name: this.name,
      ...optionalField('notes', this.notes),
      shape: this.shape,
      ...optionalField('form', this.form),
      length: this.length.toDTO(),
      width: this.width.toDTO(),
      thickness: this.thickness.toDTO(),
      ...optionalField('flatness', this.flatness),
      material: { name: this.material.name, class: this.material.class },
    } as StockValuesDTO
  }

  private props(): StockProps {
    return { ...this }
  }
}
