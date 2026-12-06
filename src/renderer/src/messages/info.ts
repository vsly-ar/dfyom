// The (i) kit's own words (ui/info, ui/explain): the active (i)'s view header, its menu and the
// animation's play button. The views' labels and texts come from the caller.
// Doc: docs/conventions/info-tips.md#active-i
export const infoMessages = {
  /** The views menu's accessible name. */
  views: 'Views',
  /** The open view's `…` button. */
  otherViews: 'Other views',
  close: (view: string) => `Close ${view}`,
  /** A plain (i)'s accessible name ("About Set up the stock"; RL10: empty states, Design's labels). */
  about: (topic: string) => `About ${topic}`,
  play: 'Play animation',
  pause: 'Pause animation',
} as const
