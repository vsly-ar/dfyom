// Hardening DF205, DF986: a tone while the probe input is closed (`Pn:P`: the plate touched to the
// bit, a touch-off, the probe test), since the operator watches the probe, not the screen. It sounds
// as long as the contact lasts, at least `TONE_MIN_S`, so a short touch is heard too. A Web Audio
// oscillator, no asset; one at most, so a chattering input holds the tone instead of stacking.
// DF997: a mute (the app setting `probeToneMuted`, so every window) that ends when the input reads
// open, for an input stuck closed. Doc: docs/modes/run-probing.md#probe-tone-df205-df986
import { useEffect } from 'react'
import type { RunStatus } from '../../../../core/run/service'
import { useShell } from '../../shell/ShellContext'
import { isConnected } from './machine-state'
import { probeTouching } from './probe-check'
import { useRunStore } from './run-store'

/** The shortest tone (s), counted from the last time the input closed. */
export const TONE_MIN_S = 0.1
/** The fade in and out (s): without one the tone's start and end click. */
export const TONE_FADE_S = 0.01
/** The tone: a soft 1.2 kHz sine. */
const TONE_HZ = 1200
const TONE_GAIN = 0.2

type AudioCtor = new () => AudioContext

export interface ProbeTone {
  /** The input is in contact: the tone starts, or goes on. */
  on(): void
  /** It is not: the tone fades out, once it has lasted `TONE_MIN_S`. */
  off(): void
  /** Silence now, for good: the audio context closes. */
  dispose(): void
}

interface Voice {
  readonly osc: OscillatorNode
  readonly gain: GainNode
  /** The context's time of the last `on` that raised it. */
  since: number
  /** Set while it fades out: removes the oscillator after the fade. */
  ending?: ReturnType<typeof setTimeout> | undefined
}

/** The tone on one audio context (created on first use); nothing without Web Audio. */
export function createProbeTone(
  Ctor: AudioCtor | undefined = (globalThis as { AudioContext?: AudioCtor }).AudioContext,
): ProbeTone {
  let ctx: AudioContext | undefined
  let voice: Voice | undefined
  let disposed = false

  /** From the level it has now, so a tone caught in its fade does not jump. */
  const rampUp = (gain: GainNode, t: number) => {
    const from = gain.gain.value
    gain.gain.cancelScheduledValues(t)
    gain.gain.setValueAtTime(from, t)
    gain.gain.linearRampToValueAtTime(TONE_GAIN, t + TONE_FADE_S)
  }
  const remove = (v: Voice) => {
    if (v.ending !== undefined) clearTimeout(v.ending)
    if (voice === v) voice = undefined
    v.osc.stop()
    v.osc.disconnect()
    v.gain.disconnect()
  }

  return {
    on() {
      if (Ctor === undefined || disposed) return
      if (voice !== undefined && voice.ending === undefined) return
      try {
        ctx ??= new Ctor()
        if (ctx.state === 'suspended') void ctx.resume().catch(() => undefined)
        const t = ctx.currentTime
        if (voice !== undefined) {
          // closed again while fading: the same oscillator goes on
          clearTimeout(voice.ending)
          voice.ending = undefined
          voice.since = t
          rampUp(voice.gain, t)
          return
        }
        const osc = ctx.createOscillator()
        const gain = ctx.createGain()
        osc.type = 'sine'
        osc.frequency.value = TONE_HZ
        gain.gain.value = 0
        osc.connect(gain).connect(ctx.destination)
        rampUp(gain, t)
        osc.start(t)
        voice = { osc, gain, since: t }
      } catch {
        // no audio device: the tone is a convenience, the input stays shown
      }
    },
    off() {
      const v = voice
      if (ctx === undefined || v === undefined || v.ending !== undefined) return
      const t = ctx.currentTime
      // the fade is on the audio clock: a late timer leaves silence, not a tone
      const end = Math.max(t, v.since + TONE_MIN_S)
      v.gain.gain.setValueAtTime(TONE_GAIN, end)
      v.gain.gain.linearRampToValueAtTime(0, end + TONE_FADE_S)
      v.ending = setTimeout(() => remove(v), (end + TONE_FADE_S - t) * 1000 + 20)
    },
    dispose() {
      disposed = true
      if (voice !== undefined) remove(voice)
      void ctx?.close().catch(() => undefined)
      ctx = undefined
    },
  }
}

/** Whether the tone sounds: contact on an open connection (a lost one never keeps it on). */
export const probeSounds = (s: RunStatus): boolean => isConnected(s) && probeTouching(s)

/**
 * DF997: the mute ends when the input reads open on a connection (a closed one says nothing), so
 * an input put right sounds again at the next touch.
 */
export const probeMuteEnds = (s: RunStatus): boolean => isConnected(s) && !probeTouching(s)

/** Sounds the probe contact this window sees (mounted once, with the machine toolbar). */
export function useProbeBeep(): void {
  const store = useRunStore()
  const { settings } = useShell()
  useEffect(() => {
    const tone = createProbeTone()
    const follow = () => {
      const s = store.getState().status
      const muted = settings.getState().settings.probeToneMuted
      if (muted && probeMuteEnds(s)) settings.getState().update({ probeToneMuted: false })
      if (probeSounds(s) && !muted) tone.on()
      else tone.off()
    }
    follow()
    const stopRun = store.subscribe(follow)
    const stopSettings = settings.subscribe(follow)
    return () => {
      stopRun()
      stopSettings()
      tone.dispose()
    }
  }, [store, settings])
}
