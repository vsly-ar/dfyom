// The shapes one laser mark draws together (DF1364), under its Shape picker: a list of light rows
// (a line-art logo has hundreds) with the shape's outline and name, "Edit shape" and "Remove" for the
// chosen row, and "Add shape" with the part's other shapes, a new one or a drawing's. Every change
// is one command without a `center`, so the shapes that stay keep their place on the face.
// Doc: docs/modes/design-mark.md#several-shapes-df1364
import { memo, useId, useMemo, useRef, useState } from 'react'
import { namedIds } from '../../../../core/design/operation'
import { MARK_SHAPES_MAX } from '../../../../core/design/part.dto'
import type { ShapeDTO } from '../../../../core/design/shape.dto'
import { designMessages } from '../../messages/design'
import { Button, Field, Icon, Select } from '../../ui'
import styles from './Design.module.css'
import { shapeArgs } from './model'
import { IMPORT_SVG, NEW_SHAPE } from './operation-shape'
import type { OperationFieldsContext } from './OperationFields'
import { namedShapeOptions, shapeActionOptions } from './ShapePicker'
import { ShapePreview } from './ShapePreview'

const m = designMessages.inspector.mark
const tips = designMessages.inspector.tips
const NO_SHAPES: readonly ShapeDTO[] = []

/** A mark's placement drawing `ids`, without its position: what stays keeps its place. */
export function shapesArgs(
  shape: Parameters<typeof shapeArgs>[0],
  ids: readonly string[],
): Record<string, unknown> {
  const { center: _c, shapeId: _s, moreShapeIds: _m, ...rest } = shapeArgs(shape)
  const [shapeId, ...more] = ids
  return { ...rest, shapeId, ...(more.length === 0 ? {} : { moreShapeIds: more }) }
}

export function MarkShapes({ ctx }: { ctx: OperationFieldsContext }): React.JSX.Element | null {
  const op = ctx.op
  const list = useRef<HTMLUListElement>(null)
  const add = useRef<HTMLButtonElement>(null)
  const listId = useId()
  const [chosen, setChosen] = useState<string>()
  const all = ctx.part.dto.shapes ?? NO_SHAPES
  const names = useMemo(() => new Map(all.map((s) => [s.id, s.name])), [all])
  if (op.kind !== 'mark' || op.shape.kind !== 'named') return null
  const shape = op.shape
  const ids = namedIds(shape)
  const at = Math.max(0, chosen === undefined ? 0 : ids.indexOf(chosen))
  const current = ids[at]!
  const actions = ctx.readOnly ? undefined : ctx.shapeActions
  const full = ids.length >= MARK_SHAPES_MAX

  const choose = (i: number) => {
    const next = Math.min(ids.length - 1, Math.max(0, i))
    setChosen(ids[next])
    list.current?.children[next]?.scrollIntoView?.({ block: 'nearest' })
  }
  const remove = () => {
    if (actions === undefined || ids.length < 2) return
    setChosen(ids[at + 1] ?? ids[at - 1])
    // the list goes with the second-last shape
    if (ids.length === 2) add.current?.focus()
    ctx.send(
      {
        shape: shapesArgs(
          shape,
          ids.filter((id) => id !== current),
        ),
      },
      'shape',
    )
  }
  const onKeyDown = (e: React.KeyboardEvent) => {
    const to: Record<string, number> = {
      ArrowDown: at + 1,
      ArrowUp: at - 1,
      PageDown: at + 6,
      PageUp: at - 6,
      Home: 0,
      End: ids.length - 1,
    }
    if (e.key in to) choose(to[e.key]!)
    else if (e.key === 'Enter') actions?.editShape(current)
    else if (e.key === 'Delete') remove()
    else return
    e.preventDefault()
    // Delete here takes the shape out of the mark, never the mark out of the part
    e.stopPropagation()
  }

  return (
    <>
      {ids.length < 2 ? null : (
        <>
          <Field
            label={m.shapes}
            info={tips.markShapes}
            readOnly={ctx.readOnly}
            className={styles['markShapesField']}
          >
            <ul
              ref={list}
              role="listbox"
              aria-label={m.shapes}
              aria-activedescendant={`${listId}-${current}`}
              tabIndex={0}
              className={styles['markShapes']}
              onKeyDown={onKeyDown}
            >
              {ids.map((id) => (
                <Row
                  key={id}
                  rowId={`${listId}-${id}`}
                  id={id}
                  name={names.get(id) ?? id}
                  shapes={all}
                  selected={id === current}
                  onChoose={setChosen}
                  onEdit={actions?.editShape}
                />
              ))}
            </ul>
          </Field>
          {actions === undefined ? null : (
            <div className={styles['pickerActions']}>
              <Button
                size="sm"
                icon={<Icon name="edit" />}
                onClick={() => actions.editShape(current)}
              >
                {designMessages.inspector.picker.editShape}
              </Button>
              <Button size="sm" icon={<Icon name="delete" />} onClick={remove}>
                {m.removeShape}
              </Button>
            </div>
          )}
        </>
      )}
      {actions === undefined ? null : <AddShape ctx={ctx} ids={ids} full={full} trigger={add} />}
    </>
  )
}

const Row = memo(function Row({
  rowId,
  id,
  name,
  shapes,
  selected,
  onChoose,
  onEdit,
}: {
  rowId: string
  id: string
  name: string
  shapes: readonly ShapeDTO[]
  selected: boolean
  onChoose: (id: string) => void
  onEdit: ((id: string) => void) | undefined
}): React.JSX.Element {
  return (
    <li
      id={rowId}
      role="option"
      aria-selected={selected}
      className={styles['markShape']}
      onClick={() => onChoose(id)}
      onDoubleClick={() => onEdit?.(id)}
    >
      <span aria-hidden="true">
        <ShapePreview shapeId={id} shapes={shapes} />
      </span>
      <span className={styles['markShapeName']}>{name}</span>
    </li>
  )
})

function AddShape({
  ctx,
  ids,
  full,
  trigger,
}: {
  ctx: OperationFieldsContext
  ids: readonly string[]
  full: boolean
  trigger: React.Ref<HTMLButtonElement>
}): React.JSX.Element | null {
  const dto = ctx.part.dto
  const options = useMemo(() => {
    const drawn = new Set(ids)
    // a feature's owned shapes (patterns P1) are not offered
    const free = (dto.shapes ?? []).filter((s) => s.owner === undefined && !drawn.has(s.id))
    return [...namedShapeOptions(dto, free), ...shapeActionOptions(false)]
  }, [dto, ids])
  const op = ctx.op
  if (op.kind !== 'mark') return null
  const choose = (value: string) => {
    if (value === NEW_SHAPE) return ctx.shapeActions?.newShape(true)
    if (value === IMPORT_SVG) return ctx.shapeActions?.importSvg(true)
    ctx.send({ shape: shapesArgs(op.shape, [...ids, value]) }, 'shape')
  }
  return (
    <Field label={m.addShape} info={tips.markAddShape}>
      <Select
        ref={trigger}
        options={options}
        // never a value: each choice adds
        value=""
        placeholder={full ? m.addShapeFull(MARK_SHAPES_MAX) : m.addShapePlaceholder}
        disabled={full}
        onValueChange={choose}
      />
    </Field>
  )
}
