// The native file dialogs' titles. A leaf module (no Electron import) so the hidden e2e stubs,
// which answer a native dialog by its title, import the same strings: a renamed dialog (IM2's
// "Import drawing") cannot leave a stub answering it with the wrong file.
// Doc: docs/conventions/ui.md#project-files, docs/conventions/testing.md
export const DIALOG_TITLES = {
  openProject: 'Open project',
  saveProject: 'Save project',
  exportGcode: 'Export gCode',
  importReference: 'Import reference',
  /** SVG and DXF since IM2 (docs/plans/archive/v0.6-import.md). */
  importDrawing: 'Import drawing',
  /** File › Import… (IM9): every format; the window picks the flow by the extension. */
  importAny: 'Import',
  /** A text's font file (docs/modes/text.md#parameters). */
  chooseFont: 'Choose font',
} as const
