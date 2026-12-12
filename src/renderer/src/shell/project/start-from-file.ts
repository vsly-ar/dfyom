// The reference-first start (UX audit 3 H1): with no project open, File › Import…, the start
// panel's "Import model…" and Open project on a model file (M10) start a project named after the
// file (in the last stock's units) and hand the file to Design's import host, which makes the part
// and sizes its stock to the model (ImportHost, ModelImportDialog). A cancelled file dialog or a
// project that did not open does nothing more.
// Doc: docs/modes/import.md#ui, docs/modes/reference-model.md#stock-to-model
import type { PreloadApi } from '../../../../shared/preload-api'
import { fileStem } from '../../modes/design/import-kind'
import type { SettingsStore } from '../../state/settings'
import type { UiStore } from '../../state/ui-store'
import type { ProjectFiles } from './files'

export interface StartDeps {
  readonly bridge: { readonly files: Pick<PreloadApi['files'], 'chooseImport'> }
  readonly files: ProjectFiles
  readonly ui: UiStore
  readonly settings: SettingsStore
}

/** Asks for the file unless given, starts its project and requests its import. */
export async function startFromFile(deps: StartDeps, path?: string): Promise<void> {
  const chosen = path ?? (await deps.bridge.files.chooseImport())
  if (chosen === null) return
  const units = deps.settings.getState().settings.lastStock?.units ?? 'mm'
  // DF593: the request is in before the project opens, so Design does not offer the Stock
  // dialog for the moment the new project has no part
  const ui = deps.ui.getState()
  ui.setMode('design')
  ui.requestImport({ path: chosen })
  const opened = await deps.files.getState().create(fileStem(chosen), units)
  if (!opened) deps.ui.getState().requestImport(null)
}
