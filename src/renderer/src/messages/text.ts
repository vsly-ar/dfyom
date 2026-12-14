// User-facing strings of the text inspector and its font picker. Terms from docs/glossary.md
// (text, single-line font, outline font, cap height, baseline).
// Doc: docs/modes/text.md#ui
export const textMessages = {
  groups: {
    text: 'Text',
    layout: 'Layout',
    placement: 'Placement',
    cut: 'Cut',
  },
  text: 'Text',
  font: 'Font',
  height: 'Height',
  letterSpacing: 'Letter spacing',
  lineSpacing: 'Line spacing',
  align: 'Align',
  aligns: { left: 'Left', center: 'Centre', right: 'Right' } as Record<string, string>,
  on: 'On',
  /** "Position X" on the top, "Position u" on the other faces. */
  center: (axis: string) => `Position ${axis}`,
  anchor: 'Anchor',
  rotation: 'Rotation',
  mirror: 'Mirror',
  cut: 'Cut',
  cuts: { engrave: 'Engrave', pocket: 'Pocket' } as Record<string, string>,
  /** Why Pocket waits (hidden text; the field's (i) says it too). */
  pocketHint: 'A single-line font has no inside to pocket.',
  depth: 'Depth',
  tool: 'Tool',
  detach: 'Detach',
  detachLine: 'A plain shape and its operation, no longer a text',

  /** The font picker's list (docs/modes/text.md#ui). */
  picker: {
    search: 'Search fonts',
    groups: { builtin: 'Built-in', project: 'In this project', installed: 'Installed' } as Record<
      string,
      string
    >,
    singleLine: 'Single-line',
    sample: 'Aa',
    file: 'Font file…',
    none: 'No fonts',
    loading: 'Reading fonts…',
  },

  /** The read-out under the name: "2 lines · 11 characters". */
  readout: (lines: number, characters: number): string =>
    `${lines} ${lines === 1 ? 'line' : 'lines'} · ${characters} ${characters === 1 ? 'character' : 'characters'}`,

  /** The inspector fields' help tips (docs/conventions/info-tips.md#copy-rules). */
  tips: {
    text: {
      what: 'What is cut; a line break starts a new line. The 3D view follows while you type.',
      more: { article: 'text', anchor: 'fonts' },
    },
    font: {
      what: 'Single-line fonts are engraved, outline fonts can be pocketed. A picked font is copied into the project: do not share one that holds a commercial font.',
      more: { article: 'text', anchor: 'fonts' },
    },
    height: {
      what: 'How tall a capital H is, the size you measure on a sign.',
      typical: '5–10 mm (labels) · 20–50 mm (signs)',
      more: { article: 'text', anchor: 'layout' },
    },
    letterSpacing: {
      what: 'Extra space between the letters; a negative value moves them together.',
      typical: '0 mm · 0.5–1 mm (small engraved text)',
      more: { article: 'text', anchor: 'layout' },
    },
    lineSpacing: {
      what: 'Distance from one line’s baseline to the next, as a multiple of the height.',
      typical: '1.4–1.8',
      more: { article: 'text', anchor: 'layout' },
    },
    align: {
      what: 'How the lines sit to each other, measured on the letters themselves.',
      more: { article: 'text', anchor: 'layout' },
    },
    on: {
      what: 'The [[face-target|face]] the text is cut into.',
      more: { article: 'text', anchor: 'placement' },
    },
    center: {
      what: 'Where the anchor of the text’s box goes, measured on the face.',
      more: { article: 'text', anchor: 'placement' },
    },
    anchor: {
      what: 'The point of the text’s box that the position gives; changing it keeps the text in place.',
      more: { article: 'text', anchor: 'placement' },
    },
    rotation: {
      what: 'Turns the text counter-clockwise.',
      unset: '0°',
      more: { article: 'text', anchor: 'placement' },
    },
    mirror: {
      what: 'Flips the text, for letters read from the other side of clear material or for a stamp.',
      more: { article: 'text', anchor: 'placement' },
    },
    cut: {
      what: 'Engrave follows the strokes or, with an outline font, the edges of the letters. Pocket clears the inside of the letters and needs an outline font.',
      more: { article: 'text', anchor: 'cut' },
    },
    depth: {
      what: 'How deep the letters are cut; with a V-bit a deeper groove is a wider one.',
      typical: '0.3–0.8 mm (engrave) · 1–3 mm (pocket)',
      more: { article: 'text', anchor: 'cut' },
    },
  },
} as const
