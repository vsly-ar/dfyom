// Adopted from cnc-code `src/ui/explain/Anim.tsx` (port: the structure as-is; reduced motion is
// DFYOM's `useReducedMotion`, the OS or the app setting; the play button an `IconButton`). A short
// looping animation for an `anim` view: it plays three loops and stops on its last frame with a
// play button; under reduced motion it starts stopped, on a still frame. React only; the frames
// are the caller's SVG. Doc: docs/conventions/info-tips.md#accessibility
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { infoMessages as m } from '../../messages/info'
import { Icon } from '../icons/Icon'
import { IconButton } from '../IconButton/IconButton'
import { useReducedMotion } from '../motion'
import styles from './explain.module.css'

/** Where a timeline is after `elapsed` s of `loops` loops of `seconds` each: 0–1, and done. */
export function animFrame(
  elapsed: number,
  seconds: number,
  loops: number,
): { t: number; done: boolean } {
  if (elapsed >= seconds * loops) return { t: 1, done: true }
  return { t: (elapsed % seconds) / seconds, done: false }
}

export function Anim(props: {
  /** What it shows, with the numbers it uses: its text alternative. */
  label: string
  /** One loop, s. */
  seconds: number
  loops?: number
  /** The frame shown while stopped before playing (reduced motion), 0–1. Default: the last. */
  still?: number
  /** Draws the frame at `t` (0 = start of a loop, 1 = its end). */
  children(t: number): ReactNode
}): React.JSX.Element {
  const reduced = useReducedMotion()
  const loops = props.loops ?? 3
  const [playing, setPlaying] = useState(!reduced)
  const [t, setT] = useState(reduced ? (props.still ?? 1) : 0)
  const start = useRef(0)

  useEffect(() => {
    if (!playing) return
    let frame = 0
    start.current = performance.now()
    const tick = (now: number) => {
      const f = animFrame((now - start.current) / 1000, props.seconds, loops)
      setT(f.t)
      if (f.done) setPlaying(false)
      else frame = requestAnimationFrame(tick)
    }
    frame = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(frame)
  }, [playing, props.seconds, loops])

  return (
    <div className={styles['anim']} data-playing={playing}>
      <div role="img" aria-label={props.label}>
        {props.children(t)}
      </div>
      <IconButton
        className={styles['animPlay']}
        label={playing ? m.pause : m.play}
        icon={<Icon name={playing ? 'pause' : 'play'} />}
        onClick={() => setPlaying(!playing)}
      />
    </div>
  )
}
