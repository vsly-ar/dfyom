// The coordinate tool's pins (hardening DF616): points the user clicked, kept while the tool is on
// (nothing is stored in the project, like the measure tool's points). The 3D view keeps them in the
// part frame (each mode reads them in its own frame), the Shape Editor in the shape frame. A new
// pin is the selected one; Delete removes the selected pin, Clear pins all. Pure.
// Doc: docs/conventions/ui.md#coordinates-df616df619

export interface CoordPin<P> {
  readonly id: number
  readonly at: P
}

export interface PinState<P> {
  readonly pins: readonly CoordPin<P>[]
  readonly selected: number | null
  readonly next: number
}

export type PinAction<P> =
  | { readonly kind: 'add'; readonly at: P }
  | { readonly kind: 'select'; readonly id: number | null }
  | { readonly kind: 'remove'; readonly id?: number | undefined }
  | { readonly kind: 'clear' }

export const NO_PINS: PinState<never> = { pins: [], selected: null, next: 1 }

export function pinsReducer<P>(s: PinState<P>, a: PinAction<P>): PinState<P> {
  switch (a.kind) {
    case 'add':
      return { pins: [...s.pins, { id: s.next, at: a.at }], selected: s.next, next: s.next + 1 }
    case 'select':
      return a.id === s.selected || (a.id !== null && !s.pins.some((p) => p.id === a.id))
        ? s
        : { ...s, selected: a.id }
    case 'remove': {
      const id = a.id ?? s.selected
      if (id === null || !s.pins.some((p) => p.id === id)) return s
      return {
        ...s,
        pins: s.pins.filter((p) => p.id !== id),
        selected: s.selected === id ? null : s.selected,
      }
    }
    case 'clear':
      return s.pins.length === 0 ? s : { ...s, pins: [], selected: null }
  }
}
