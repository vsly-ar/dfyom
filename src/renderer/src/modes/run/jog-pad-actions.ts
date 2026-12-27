// DF1518: what the jog keys do on a shown jog pad beyond pressing one of its buttons: the custom
// step's field and the jog feed's slider. The pad registers them on its own elements, so a key acts
// on the pad it finds in the page (the navigator's, the jog overlay's, a dialog's own), with that
// pad's values. Doc: docs/conventions/ui.md#app-hotkeys-df677

export interface CustomStepActions {
  /** Chooses the custom step; its name, or undefined while no valid one is entered. */
  choose(): string | undefined
  /** Puts the focus in the field with its text selected. */
  edit(): void
}

export interface JogFeedActions {
  /** One slider step down or up, within the range; the feed as shown, or that it is at its end. */
  by(sign: 1 | -1): string
}

/** By the picker's `[data-jog-steps]` element. */
export const customStepActions = new WeakMap<Element, CustomStepActions>()
/** By the pad's `[data-jog-pad]` element. */
export const jogFeedActions = new WeakMap<Element, JogFeedActions>()
