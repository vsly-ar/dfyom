// The (i) kit's own words (ui/info, ui/explain): the active (i)'s view header, its menu, the
// animation's play button and a help tip's lines (DF229). The views' labels and texts come from the caller.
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
  /** DF229: a help tip's muted lines (docs/conventions/info-tips.md#anatomy). */
  typical: 'Typical',
  unset: 'Unset',
  grbl: 'GRBL',
  /** A help tip's link to its article in the Help window. */
  more: 'More ›',
  moreLabel: 'More in Help',
  /** A `$N` chip for speech (the chip itself is hidden from screen readers). */
  grblSpeech: (numbers: readonly number[]): string =>
    numbers.length === 1
      ? `GRBL setting ${numbers[0]}`
      : numbers.every((n, i) => i === 0 || n === numbers[i - 1]! + 1) && numbers.length > 2
        ? `GRBL settings ${numbers[0]} to ${numbers.at(-1)}`
        : `GRBL settings ${numbers.join(', ')}`,
} as const
