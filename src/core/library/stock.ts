/**
 * Stock: the material a part is cut from: a rectangular block, or a round bar lying flat (DF1532).
 * `length`, `width` and `thickness` are the bounding box of every shape; `stockGeometry` adds the
 * shape. Doc: docs/architecture/library.md#stock
 */
import { construct, invariants } from '../../shared/model'
import { None, Some, type AppResult, type Option } from '../../shared/result'
import type { StockGeometry } from '../geometry/model'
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
  FORMS_OF,
  type StockFlatness,
  type StockForm,
  type StockShape,
  type StockValuesDTO,
} from './stock.dto'

export interface StockMaterial {
  readonly name: string
  readonly class: MaterialClass
}

export interface StockProps {
  readonly name: string
  readonly notes: Option<string>
  readonly shape: StockShape
  /** The form picked for it; none: the suggested one (DF1531). */
  readonly form: Option<StockForm>
  /** The bounding box; a round bar's width and thickness are both its diameter. */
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

/** A stock's box and shape in mm, as the geometry and the simulated cut take it (DF1532). */
export const stockGeometry = (
  s: Pick<StockProps, 'length' | 'width' | 'thickness' | 'shape'>,
): StockGeometry => ({
  length: s.length.canonical,
  width: s.width.canonical,
  thickness: s.thickness.canonical,
  // (a block says nothing, so what is keyed by its geometry keeps its keys)
  ...(s.shape === 'roundBar' ? { shape: 'roundBar' } : {}),
})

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
    readonly shape: StockShape,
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
      if (shape === 'block') {
        checkPositive(c, ['width'], width, 'length')
        checkPositive(c, ['thickness'], thickness, 'length')
      } else checkPositive(c, ['diameter'], thickness, 'length')
      checkText(c, ['material', 'name'], material.name, 1, NAME_MAX)
      const f = form.mapOr<StockForm | null>(null, (v) => v)
      c.check(
        f === null || (FORMS_OF[shape] as readonly StockForm[]).includes(f),
        ['form'],
        'notForShape',
        `a ${shape} is not called ${f}`,
      )
      if (shape === 'roundBar') {
        c.check(width.canonical === thickness.canonical, ['diameter'], 'round', 'must be one')
        c.check(flatness.isNone(), ['flatness'], 'notForShape', 'a round bar has no flat faces')
      }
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
    const box =
      dto.shape === 'roundBar'
        ? collectFields({
            length: quantityFromDTO(dto.length, 'length'),
            diameter: quantityFromDTO(dto.diameter, 'diameter'),
          }).map(({ length, diameter }) => ({ length, width: diameter, thickness: diameter }))
        : collectFields({
            length: quantityFromDTO(dto.length, 'length'),
            width: quantityFromDTO(dto.width, 'width'),
            thickness: quantityFromDTO(dto.thickness, 'thickness'),
          })
    const flatness = dto.shape === 'roundBar' ? undefined : dto.flatness
    return box.andThen((q) =>
      Stock.create({
        name: dto.name,
        notes: toOption(dto.notes),
        shape: dto.shape,
        form: toOption(dto.form),
        material: dto.material,
        flatness: flatness === undefined || flatness === FLATNESS_UNKNOWN ? None : Some(flatness),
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
      ...(this.shape === 'roundBar'
        ? { diameter: this.thickness.toDTO(), axis: 'x' }
        : { width: this.width.toDTO(), thickness: this.thickness.toDTO() }),
      ...optionalField('flatness', this.flatness),
      material: { name: this.material.name, class: this.material.class },
    } as StockValuesDTO
  }

  private props(): StockProps {
    return { ...this }
  }
}
