// Hardening DF205: a short beep when the probe input closes (`Pn:P` goes active: the plate touched
// to the bit, a touch-off, the probe test), since the operator watches the probe, not the screen.
// A Web Audio oscillator, no asset; at most one beep per `BEEP_GAP_MS`, so a chattering input does
// not buzz. Doc: docs/modes/run-probing.md#probe-beep-df205
import { useEffect } from 'react'
import { probeTouching } from './probe-check'
import { useRunStore } from './run-store'

/** The shortest time between two beeps (ms). */
export const BEEP_GAP_MS = 800
/** The beep: a soft 1.2 kHz sine, 90 ms with a short fade. */
const BEEP_HZ = 1200
const BEEP_S = 0.09

type AudioCtor = new () => AudioContext

/** Plays the beep on `ctx` (created on first use); nothing without Web Audio. */
export function createBeeper(
  Ctor: AudioCtor | undefined = (globalThis as { AudioContext?: AudioCtor }).AudioContext,
): () => void {
  let ctx: AudioContext | undefined
  return () => {
    if (Ctor === undefined) return
    try {
      ctx ??= new Ctor()
      if (ctx.state === 'suspended') void ctx.resume()
      const t = ctx.currentTime
      const osc = ctx.createOscillator()
      const gain = ctx.createGain()
      osc.type = 'sine'
      osc.frequency.value = BEEP_HZ
      gain.gain.setValueAtTime(0.0001, t)
      gain.gain.exponentialRampToValueAtTime(0.2, t + 0.01)
      gain.gain.exponentialRampToValueAtTime(0.0001, t + BEEP_S)
      osc.connect(gain).connect(ctx.destination)
      osc.start(t)
      osc.stop(t + BEEP_S + 0.02)
    } catch {
      // no audio device: the beep is a convenience, the input stays shown
    }
  }
}

/**
 * Decides when to beep: on the input going touching (open → touching), never twice within
 * `gapMs`. Pure, for the hook and the tests.
 */
export function beepGate(gapMs = BEEP_GAP_MS): (touching: boolean, now: number) => boolean {
  let was = false
  let last = Number.NEGATIVE_INFINITY
  return (touching, now) => {
    const rising = touching && !was
    was = touching
    if (!rising || now - last < gapMs) return false
    last = now
    return true
  }
}

/** Beeps on every probe contact this window sees (mounted once, with the machine toolbar). */
export function useProbeBeep(): void {
  const store = useRunStore()
  useEffect(() => {
    const beep = createBeeper()
    const gate = beepGate()
    gate(probeTouching(store.getState().status), Date.now())
    return store.subscribe((s) => {
      if (gate(probeTouching(s.status), Date.now())) beep()
    })
  }, [store])
}
