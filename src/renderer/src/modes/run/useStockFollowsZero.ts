// Hardening DF620/DF621: the stock follows the zero. After this window sets X and/or Y zero for a
// plan setup (`RunState.zeroed`, any path: Zero buttons, Set X/Y zero and its probing, the
// alignment step, the setup change, a quick slot, a restore), the setup's stock placement moves to
// the corner Run measures on the zeroed axes (`plan.setup.placeFromZero`, one undo step "Move
// stock to the new zero"), then the plan's toolpaths are generated again (`plan.toolpath.generate`,
// incremental through the cache) so Plan's reach and travel checks (SP3, DF255) read the new
// placement: a cut past the travel shows in Run's "Stock on the machine" and in Plan right after
// zeroing, not first at Start. Zeros in quick succession (X, then Y) are one move (debounced);
// hardening DF627: however far apart they come, the moves run one after the other and a move
// that starts from the placement the chip's move left joins the chip (one Undo back to before
// the first), so the outcome does not depend on the click timing (a loaded machine split the
// e2e's X-then-Y into two moves, and Undo restored only the second's start).
// Only where plan.setup.update may edit the placement (draft, settled design; SQ5) and not on a
// tile copy: elsewhere the stock line's comparison stays as it was. No loop: a placement change
// never sets a zero; only a zero this window set moves the placement. Hardening DF638: the chip
// goes once the setup's placement leaves the one its move left by any route (⌘Z, Save, Plan), not
// only by its own Undo (`chipOutdated`).
// Doc: docs/modes/stock-placement.md#the-stock-follows-the-zero-df620
import { useEffect, useRef } from 'react'
import { PLACE_FROM_ZERO } from '../../../../core/run/place-from-zero'
import {
  lastCutCorner,
  PLACEMENT_TOLERANCE_MM,
  travelMins,
} from '../../../../core/run/stock-corner'
import type { ProjectDoc } from '../../../../core/project/document'
import type { PreloadApi } from '../../../../shared/preload-api'
import { useReplica, useShell } from '../../shell/ShellContext'
import { allows } from '../plan/model'
import { runSetup } from './plan-info'
import { useRun, useRunStore, type RunStore, type StockMoved, type ZeroedXY } from './run-store'

/** Zeros within this (ms) of each other move the placement once. */
export const FOLLOW_DEBOUNCE_MS = 300

/** The plan's toolpaths again (the cache keeps the unchanged ones); a refusal stays in Plan. */
export async function regenerateToolpaths(bridge: PreloadApi, planId: string): Promise<void> {
  await bridge.call('plan.toolpath.generate', { planId, skipErrors: true })
}

/** Moves the zeroed setup's placement to the measured corner; regenerates when it moved. */
export async function followZero(
  bridge: PreloadApi,
  store: RunStore,
  doc: ProjectDoc | undefined,
  zeroed: Pick<ZeroedXY, 'planId' | 'setupId' | 'axes' | 'workZero'>,
): Promise<boolean> {
  const plan = doc?.plans[zeroed.planId]
  if (plan === undefined || plan.setups.length === 0) return false
  const setup = runSetup(plan, zeroed.setupId)
  if (!allows(plan, PLACE_FROM_ZERO) || (setup.tile?.index ?? 0) > 0) return false
  const st = store.getState().status
  // the machine position is known (homed) and the travel's ends reported
  if (st.connection.state !== 'open' || !st.homed || st.envelope === undefined) return false
  const travelMin = travelMins(st.envelope)
  const serial = st.connection.target === 'serial'
  const last = lastCutCorner(st.operationRecord, plan, setup, serial, travelMin)
  const r = await bridge.call(PLACE_FROM_ZERO, {
    planId: plan.id,
    setupId: setup.id,
    axes: [...zeroed.axes],
    workZero: [...zeroed.workZero],
    travelMin,
  })
  if (!r.ok) return false
  const v = r.value as {
    moved: boolean
    before: StockMoved['before'] | null
    placement: StockMoved['after']
  }
  if (!v.moved) return false
  const before = v.before ?? undefined
  const prev = store.getState().stockMoved
  // DF627: the chip's move was the last change to this setup's placement: one chip, one Undo
  const joins =
    prev !== undefined &&
    prev.planId === plan.id &&
    prev.setupId === setup.id &&
    samePlacement(prev.after, before)
  // DF1630: a second move of an axis keeps where the stock was before the first, unless a run cut
  // at the first's place since: then the stock was there
  const known = Object.fromEntries(
    zeroed.axes.flatMap((a) => {
      const was = before?.[a]
      const cutThere =
        was !== undefined && last !== undefined && Math.abs(was - last[a]) <= PLACEMENT_TOLERANCE_MM
      const first = joins && !cutThere && prev.axes.includes(a) ? prev.known?.[a] : was
      const at = first ?? last?.[a]
      return at === undefined ? [] : [[a, at] as const]
    }),
  )
  store.getState().setStockMoved({
    known: joins ? { ...prev.known, ...known } : known,
    planId: plan.id,
    setupId: setup.id,
    axes: joins ? [...new Set([...prev.axes, ...zeroed.axes])].sort() : zeroed.axes,
    before: joins ? prev.before : before,
    after: v.placement,
  })
  await regenerateToolpaths(bridge, plan.id)
  return true
}

const samePlacement = (a: StockMoved['before'], b: StockMoved['before']): boolean =>
  a?.x === b?.x && a?.y === b?.y

/** Within this (mm) a placement read back from the document is the move's. */
const SAME_MM = 0.0005

/**
 * DF638: the chip's move against the setup's placement in the document now: `'shown'` while it
 * is the one the move left, `'other'` once it differs (undone or edited elsewhere), `'gone'` when
 * the plan or the setup is. A placement not yet the move's right after it may be the document
 * catching up: the caller drops the chip only after it saw `'shown'` once.
 */
export function chipPlacement(
  moved: StockMoved,
  doc: ProjectDoc | undefined,
): 'shown' | 'other' | 'gone' {
  const setup = doc?.plans[moved.planId]?.setups.find((s) => s.id === moved.setupId)
  if (setup === undefined) return 'gone'
  const p = setup.placement
  const near = (a: number | undefined, b: number | undefined) =>
    a === undefined || b === undefined ? a === b : Math.abs(a - b) < SAME_MM
  return near(p?.x, moved.after.x) && near(p?.y, moved.after.y) ? 'shown' : 'other'
}

/** The chip's Undo: the placement before the move (absent axes cleared), then the toolpaths. */
export async function undoStockMove(
  bridge: PreloadApi,
  store: RunStore,
  moved: StockMoved,
): Promise<boolean> {
  const b = moved.before
  const mm = (v: number | undefined) => (v === undefined ? null : `${v} mm`)
  const r = await bridge.call('plan.setup.update', {
    planId: moved.planId,
    setupId: moved.setupId,
    placement: b === undefined ? null : { x: mm(b.x), y: mm(b.y) },
  })
  if (!r.ok) return false
  store.getState().setStockMoved(undefined)
  await regenerateToolpaths(bridge, moved.planId)
  return true
}

/** Mounted once per Run window (with the run dialogs). */
export function useStockFollowsZero(): void {
  const { bridge } = useShell()
  const store = useRunStore()
  const replica = useReplica()
  const doc = useRef<ProjectDoc | undefined>(undefined)
  doc.current = replica.status === 'open' ? replica.doc : undefined
  const zeroed = useRun((s) => s.zeroed)
  // DF638: the chip goes once its placement changed by any route (seen as the move's first);
  // not while a move runs (its own change lands before its chip, which may join this one)
  const moved = useRun((s) => s.stockMoved)
  const seen = useRef(new WeakSet<StockMoved>())
  const moving = useRef(0)
  const sweep = useRef(() => {})
  sweep.current = () => {
    const chip = store.getState().stockMoved
    if (chip === undefined || moving.current > 0) return
    const placed = chipPlacement(chip, doc.current)
    if (placed === 'shown') seen.current.add(chip)
    else if (placed === 'gone' || seen.current.has(chip)) store.getState().setStockMoved(undefined)
  }
  const placed = moved === undefined ? 'gone' : chipPlacement(moved, doc.current)
  useEffect(() => sweep.current(), [moved, placed])
  const pending = useRef<{ next: ZeroedXY; timer: ReturnType<typeof setTimeout> }>(undefined)
  // DF627: one move at a time, in the order of the zeros (a move reads the chip the last one set)
  const chain = useRef<Promise<unknown>>(Promise.resolve())
  useEffect(() => {
    if (zeroed === undefined) return
    const follow = (z: ZeroedXY) => {
      moving.current++
      const run = chain.current
        .then(() => followZero(bridge, store, doc.current, z))
        .finally(() => {
          moving.current--
          sweep.current()
        })
      // a failed move (the bridge gone with the window) does not stop the next one
      chain.current = run.catch(() => false)
    }
    const p = pending.current
    let next = zeroed
    if (p !== undefined) {
      clearTimeout(p.timer)
      if (p.next.planId === zeroed.planId && p.next.setupId === zeroed.setupId)
        // X then Y: one move over both axes, at the latest G54
        next = { ...zeroed, axes: [...new Set([...p.next.axes, ...zeroed.axes])].sort() }
      // another setup: the earlier zero moves its own setup now
      else follow(p.next)
    }
    const timer = setTimeout(() => {
      pending.current = undefined
      follow(next)
    }, FOLLOW_DEBOUNCE_MS)
    pending.current = { next, timer }
  }, [zeroed, bridge, store])
  useEffect(
    () => () => {
      if (pending.current !== undefined) clearTimeout(pending.current.timer)
    },
    [],
  )
}
