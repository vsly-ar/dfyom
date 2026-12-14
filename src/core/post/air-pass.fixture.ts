// Test-only: an independent reading of posted gCode for the air pass (docs/modes/run-air-pass.md).
// It knows nothing of the transform or the post: plain words, modal state, absolute millimetres.

export interface ReadMove {
  readonly g: number
  /** Work coordinates (mm); undefined = not known yet. */
  readonly to: readonly (number | undefined)[]
  readonly feed: number | undefined
  /** Arc centre offsets (mm). */
  readonly ij: readonly number[]
  readonly line: number
}

export interface ReadProgram {
  readonly moves: readonly ReadMove[]
  /** `G53` lines as written. */
  readonly machineMoves: readonly string[]
  /** The lines that wait for a new tool and its Z zero. */
  readonly zeroed: readonly number[]
  /** Every M word with the line it is on, and the dwells. */
  readonly words: readonly { readonly word: string; readonly line: number }[]
}

/** Reads `lines`: at a tool change Z is zeroed again (unknown); moves that go nowhere are left out. */
export function readGcode(lines: readonly string[]): ReadProgram {
  let scale = 1
  let g = 0
  let feed: number | undefined
  let pos: (number | undefined)[] = [undefined, undefined, undefined]
  const moves: ReadMove[] = []
  const machineMoves: string[] = []
  const zeroed: number[] = []
  const words: { word: string; line: number }[] = []
  lines.forEach((raw, i) => {
    const text = raw.replace(/\([^)]*\)/g, '').replace(/;.*$/, '')
    const found = [...text.matchAll(/([A-Z])\s*(-?\d*\.?\d+)/g)].map(
      (m) => [m[1]!, Number(m[2])] as const,
    )
    for (const [k, v] of found) if (k === 'M') words.push({ word: `M${v}`, line: i + 1 })
    const codes = found.filter(([k]) => k === 'G').map(([, v]) => v)
    if (codes.includes(4)) return void words.push({ word: 'G4', line: i + 1 })
    if (codes.includes(20)) scale = 25.4
    if (codes.includes(21)) scale = 1
    if (codes.includes(91) || codes.includes(92) || codes.includes(10))
      throw new Error(`unexpected ${raw}`)
    if (codes.includes(53)) {
      machineMoves.push(raw)
      const m = codes.find((c) => c <= 3)
      if (m !== undefined) g = m
      // the work position after a machine move is not known from the text
      pos = pos.map((p, a) => (found.some(([k]) => k === 'XYZ'[a]) ? undefined : p))
      return
    }
    const motion = codes.find((c) => c <= 3)
    if (motion !== undefined) g = motion
    const f = found.find(([k]) => k === 'F')
    if (f !== undefined) feed = f[1] * scale
    // a tool change: zeroed again (a speed prompt leaves the position)
    if (/^M0 .*zero Z/.test(raw)) {
      pos = [undefined, undefined, undefined]
      zeroed.push(i + 1)
    }
    const axis = (a: string) => found.find(([k]) => k === a)?.[1]
    if (!['X', 'Y', 'Z'].some((a) => axis(a) !== undefined)) return
    const to = pos.map((p, a) => {
      const v = axis('XYZ'[a]!)
      return v === undefined ? p : v * scale
    })
    const same = to.every((v, a) => v === pos[a]) && g < 2
    pos = to
    if (!same)
      moves.push({
        g,
        to,
        feed: g === 0 ? undefined : feed,
        ij: g < 2 ? [] : [(axis('I') ?? 0) * scale, (axis('J') ?? 0) * scale],
        line: i + 1,
      })
  })
  return { moves, machineMoves, zeroed, words }
}
