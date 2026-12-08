// Adopted from cnc-code `src/ui/infoSlot.tsx` (as-is API; the slot's class is a CSS module).
// Where an active (i) opens its inline view, and the views picked per (i)
// (docs/conventions/info-tips.md#active-i). React only: the app puts the remembered picks in
// `InfoChoicesProvider`, so the kit knows nothing about the settings. Hardening DF228 RL4 ported it
// with the plain (i); RL5's `ActiveInfo` uses it, and the shell feeds the provider from the app
// settings' `infoChoices` (docs/modes/run-layout.md#implementation-rl5).
import { type ReactNode, createContext, useContext, useState } from 'react'
import { chooseView, resolveView, viewKey, type KeyedView } from './infoChoice'
import styles from './Info.module.css'

export { chooseView, resolveView, viewKey }

const SlotContext = createContext<HTMLElement | null>(null)

/** The slot the (i) inside it opens inline views in; null outside a section or group. */
export const useInfoSlot = (): HTMLElement | null => useContext(SlotContext)

/**
 * The space an inline view opens in, full width, above the row it belongs to: render `slot`
 * where the views go and wrap the row's (i) in `<InfoSlot value={el}>`.
 */
export function useInfoSlotHost(): { slot: React.JSX.Element; el: HTMLDivElement | null } {
  const [el, setEl] = useState<HTMLDivElement | null>(null)
  const slot = <div className={styles['slot']} ref={setEl} data-info-slot="" />
  return { slot, el }
}

/** Gives the (i) inside it the slot element its inline views open in. */
export const InfoSlot = SlotContext.Provider

const ScopeContext = createContext<string>('')

/**
 * DF228 RL6: what the open views belong to (a mode's selection: Run's plan and setup). When it
 * changes, every open inline view inside closes (info-tips.md: "they close when the selection or
 * mode changes"; a mode change unmounts them anyway).
 */
export const InfoScope = ScopeContext.Provider

export const useInfoScope = (): string => useContext(ScopeContext)

export interface InfoChoices {
  /** View key by (i) id; an (i) not listed opens its first view. */
  choices: Readonly<Record<string, string>>
  /** Remembers the new picks (all of them, as `chooseView` makes them). */
  choose(choices: Record<string, string>): void
  /** v0.7 PW16: the app's Show why setting: explanations start open (the Why, the explain overlay). */
  showWhy?: boolean | undefined
}

const ChoicesContext = createContext<InfoChoices>({ choices: {}, choose: () => {} })

export function InfoChoicesProvider(
  props: InfoChoices & { children: ReactNode },
): React.JSX.Element {
  const { choices, choose, showWhy } = props
  return (
    <ChoicesContext.Provider value={{ choices, choose, showWhy }}>
      {props.children}
    </ChoicesContext.Provider>
  )
}

/** v0.7 PW16: whether explanations start open (the Show why setting; off outside the app). */
export const useShowWhy = (): boolean => useContext(ChoicesContext).showWhy ?? false

/** The view the (i) `id` opens on a click, and a way to change it. */
export function useInfoChoice(
  id: string | undefined,
  views: readonly KeyedView[],
): { index: number; pick(key: string): void } {
  const { choices, choose } = useContext(ChoicesContext)
  const index = resolveView(views, id === undefined ? undefined : choices[id])
  return {
    index,
    pick(key: string) {
      if (id !== undefined) choose(chooseView(choices, id, views, key))
    },
  }
}
