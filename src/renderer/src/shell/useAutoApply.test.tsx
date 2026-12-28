// Auto-apply (DF28): due after the setting's seconds without an edit, restarted by every edit
// and change of the pending answer, never while Off, sending, running or failed, and postponed by
// a modal dialog or a held pointer (DF445). Doc: docs/architecture/apply.md#auto-apply-df28
import { act, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { PendingState } from '../state/pending'
import { autoApplyArmed, useAutoApply } from './useAutoApply'

const pending = (patch: Partial<PendingState> = {}): PendingState => ({
  known: true,
  count: 2,
  changes: [],
  applying: [],
  sending: false,
  error: null,
  applied: false,
  appliedBy: null,
  reading: false,
  version: 1,
  toolChanges: new Map(),
  rechosen: null,
  dropped: { seq: 0, last: [], plans: {} },
  ...patch,
})

describe('auto-apply', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })
  afterEach(() => {
    vi.useRealTimers()
    document.body.innerHTML = ''
  })

  it('is armed only while pending changes can apply', () => {
    expect(autoApplyArmed(pending(), 10)).toBe(true)
    expect(autoApplyArmed(pending(), 0)).toBe(false)
    expect(autoApplyArmed(pending({ count: 0 }), 10)).toBe(false)
    expect(autoApplyArmed(pending({ known: false }), 10)).toBe(false)
    expect(autoApplyArmed(pending({ sending: true }), 10)).toBe(false)
    expect(autoApplyArmed(pending({ applying: ['job1'] }), 10)).toBe(false)
    expect(
      autoApplyArmed(
        pending({ error: { code: 'internal.unexpected', message: 'x', issues: [], frames: [] } }),
        10,
      ),
    ).toBe(false)
  })

  it('applies after the delay without edits; each edit restarts the wait', () => {
    const apply = vi.fn()
    const { result, rerender } = renderHook(({ p }) => useAutoApply(p, 10, apply, 1), {
      initialProps: { p: pending() },
    })
    expect(result.current?.durationMs).toBe(10_000)
    act(() => {
      vi.advanceTimersByTime(8000)
    })
    rerender({ p: pending({ version: 2, count: 3 }) })
    act(() => {
      vi.advanceTimersByTime(8000)
    })
    expect(apply).not.toHaveBeenCalled()
    act(() => {
      vi.advanceTimersByTime(2000)
    })
    expect(apply).toHaveBeenCalledTimes(1)
    expect(result.current).toBeNull()
  })

  // DF445: a slow drag's steps keep the same pending answer ("Split part"); the Apply came in the
  // middle of the drag and split it into two undo steps
  it('restarts the wait with every edit, even when the pending answer stays the same', () => {
    const apply = vi.fn()
    const { rerender } = renderHook(({ rev }) => useAutoApply(pending(), 10, apply, rev), {
      initialProps: { rev: 1 },
    })
    for (let rev = 2; rev <= 4; rev++) {
      act(() => {
        vi.advanceTimersByTime(8000)
      })
      rerender({ rev })
    }
    expect(apply).not.toHaveBeenCalled()
    act(() => {
      vi.advanceTimersByTime(10_000)
    })
    expect(apply).toHaveBeenCalledTimes(1)
  })

  it('waits again while a pointer button is held (a drag in progress)', () => {
    const apply = vi.fn()
    renderHook(() => useAutoApply(pending(), 3, apply, 1))
    act(() => {
      window.dispatchEvent(new Event('pointerdown'))
      vi.advanceTimersByTime(3000)
    })
    expect(apply).not.toHaveBeenCalled()
    act(() => {
      window.dispatchEvent(new Event('pointerup'))
      vi.advanceTimersByTime(3000)
    })
    expect(apply).toHaveBeenCalledTimes(1)
  })

  it('does nothing while Off and stops waiting when nothing is pending', () => {
    const apply = vi.fn()
    const { result, rerender } = renderHook(({ p, s }) => useAutoApply(p, s, apply, 1), {
      initialProps: { p: pending(), s: 0 },
    })
    expect(result.current).toBeNull()
    act(() => {
      vi.advanceTimersByTime(60_000)
    })
    rerender({ p: pending(), s: 5 })
    act(() => {
      vi.advanceTimersByTime(3000)
    })
    rerender({ p: pending({ count: 0, version: 2 }), s: 5 })
    expect(result.current).toBeNull()
    act(() => {
      vi.advanceTimersByTime(10_000)
    })
    expect(apply).not.toHaveBeenCalled()
  })

  it('waits again while a modal dialog is open', () => {
    const apply = vi.fn()
    const modal = document.createElement('div')
    modal.setAttribute('data-modal-dialog', '')
    document.body.append(modal)
    renderHook(() => useAutoApply(pending(), 3, apply, 1))
    act(() => {
      vi.advanceTimersByTime(3000)
    })
    expect(apply).not.toHaveBeenCalled()
    modal.remove()
    act(() => {
      vi.advanceTimersByTime(3000)
    })
    expect(apply).toHaveBeenCalledTimes(1)
  })
})
