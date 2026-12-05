// Hardening DF228 RL5: the Tool setter (i)'s `sketch`: the setter on the bed beside the stock, its
// top against Z0 on the stock top, from the measured reference (`status.toolSetter.height`, work
// Z of the setter's top, the same number the reference line shows); without a reference the setter
// is drawn dashed, "Not measured". The stock's thickness is the setup's (else a 20 mm stand-in).
// Doc: docs/conventions/info-tips.md#adoption (Tool setter), docs/modes/run-tool-setter-outline.md
import type { UnitSystem } from '../../../core/project/document'
import { explainMessages } from '../messages/explain'
import { Diagram, DimArrow, Label, usePx } from '../ui/explain'
import { len, lenUnit } from './format'
import styles from './views.module.css'

const m = explainMessages.setter

/** The stock drawn when the setup's thickness is unknown (mm). */
const STOCK_STAND_IN = 20
/** An unmeasured setter's drawn height (mm). */
const SETTER_STAND_IN = 14
const BED = 6

export function SetterSketch({
  height,
  stockThickness,
  units,
}: {
  /** The setter top's work Z (mm; < 0 below the stock top); undefined: not measured. */
  height: number | undefined
  stockThickness: number | undefined
  units: UnitSystem
}): React.JSX.Element {
  const stock = stockThickness !== undefined && stockThickness > 0 ? stockThickness : STOCK_STAND_IN
  // y down: Z0 at 0, the bed's top at `stock`
  const top = height === undefined ? stock - SETTER_STAND_IN : -height
  const above = height !== undefined && height > 0
  const setterTop = Math.min(top, stock - 1)
  const minY = Math.min(-8, setterTop - 8)
  const unit = lenUnit(units)
  const d = height === undefined ? undefined : len(Math.abs(height), units)
  const label = m.alt({ height: d, above, unit })
  return (
    <Diagram
      box={{ x: -26, y: minY, width: 240, height: stock + BED + 2 - minY }}
      label={label}
      maxHeight={170}
    >
      <Body
        stock={stock}
        setterTop={setterTop}
        measured={height !== undefined}
        dim={d === undefined ? undefined : above ? m.above(d, unit) : m.below(d, unit)}
      />
    </Diagram>
  )
}

function Body({
  stock,
  setterTop,
  measured,
  dim,
}: {
  stock: number
  setterTop: number
  measured: boolean
  dim: string | undefined
}): React.JSX.Element {
  const px = usePx()
  const sx = 100
  const sw = 22
  return (
    <g strokeWidth={px}>
      <rect className={styles['bed']} x={-4} y={stock} width={150} height={BED} />
      <Label at={[146, stock + BED / 2]} anchor="end" tone="muted">
        {m.bed}
      </Label>
      <rect className={styles['stock']} x={0} y={0} width={70} height={stock} />
      <rect
        className={styles['plate']}
        data-dashed={measured ? undefined : ''}
        x={sx}
        y={setterTop}
        width={sw}
        height={stock - setterTop}
      />
      <Label at={[sx + sw / 2, setterTop - 7]} tone={measured ? 'normal' : 'muted'}>
        {measured ? m.setter : m.notMeasured}
      </Label>
      <line className={styles['zero']} x1={-4} y1={0} x2={150} y2={0} strokeWidth={1.5 * px} />
      <Label at={[-6, 0]} anchor="end" tone="highlight">
        {explainMessages.probe.z0}
      </Label>
      {dim === undefined || Math.abs(setterTop) < 1e-6 ? null : (
        // downwards, so the label sits on the right, clear of the setter
        <DimArrow
          from={[sx + sw + 8, Math.min(0, setterTop)]}
          to={[sx + sw + 8, Math.max(0, setterTop)]}
          label={dim}
        />
      )}
    </g>
  )
}
