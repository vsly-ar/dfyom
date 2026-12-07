// Hardening DF198 BH4: points the user picks one of in the viewport (`RunScene.pickTargets`), such
// as the bed's holes while a bolt's Hole is picked: a round target button at each point (WCS, at
// its own Z), named for assistive tech ("B2 · X 14 Y 13"), the current one filled. Generic, so a
// later pick (BH3's stock and bed holes in the pick panel) reuses it; the alignment sources (S22)
// keep their dashed rings in AlignmentLayer. Props only.
// Doc: docs/modes/bed-hole-pattern.md#4-bolts-on-the-holes-as-obstacles
import { Html } from '@react-three/drei'
import { OverlayTip } from './OverlayTip'
import styles from './Viewport.module.css'

/** One point to pick (`RunScene.pickTargets`). */
export interface PickTarget {
  readonly key: string
  /** X, Y, Z in the WCS (mm). */
  readonly at: readonly [number, number, number]
  /** Accessible name and tooltip: "B2 · X 14 Y 13". */
  readonly label: string
  /** The value the field holds now: drawn filled. */
  readonly current?: boolean | undefined
  readonly onPick: () => void
}

/** What is being picked (`data-pick` on every target, for tests and styling) and the targets. */
export interface PickTargets {
  readonly kind: string
  readonly targets: readonly PickTarget[]
}

const noRaycast = (): void => {}

export function PickTargetsLayer({ pick }: { pick: PickTargets }): React.JSX.Element {
  return (
    <group raycast={noRaycast}>
      {pick.targets.map((t) => (
        <group key={t.key} position={[t.at[0], t.at[1], t.at[2]]}>
          <Html zIndexRange={[20, 11]} className={styles['zSpotAnchor']}>
            <button
              type="button"
              className={styles['pickTarget']}
              data-pick={pick.kind}
              data-pick-key={t.key}
              data-current={t.current === true || undefined}
              aria-label={t.label}
              aria-pressed={t.current === true}
              onClick={t.onPick}
            >
              <OverlayTip>{t.label}</OverlayTip>
            </button>
          </Html>
        </group>
      ))}
    </group>
  )
}
