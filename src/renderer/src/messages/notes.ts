// Notes on operations, features, passes and setups (DF1533, docs/modes/notes.md).
import type { HelpTip } from '../ui/info/help-tip'

export const noteMessages = {
  note: 'Note',
  /** A plan operation's note from the design, read-only there. */
  fromDesign: (name: string) => `Design note: ${name}`,
  about: 'About notes',
  tip: {
    what: 'A text for whoever makes the part, also written by agents. It changes nothing that is cut.',
    more: { article: 'design-mode', anchor: 'notes' },
  } satisfies HelpTip,
  add: 'Add note',
  edit: 'Edit note',
  showAll: 'Show all',
  showLess: 'Show less',
  title: (name: string) => `Note: ${name}`,
  description: 'The note as Markdown text.',
  field: 'Text',
  aboutField: 'About the text',
  fieldTip: {
    what: 'Markdown: **bold**, *italic*, `code`, lists with -, tables. Links are shown, not opened.',
    more: { article: 'design-mode', anchor: 'notes' },
  } satisfies HelpTip,
  save: 'Save',
  cancel: 'Cancel',
  failed: 'Note not saved',
} as const
