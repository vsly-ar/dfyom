// File › Import… (Cmd/Ctrl+I) and drag and drop onto the project window (v0.6 IM9): one way in for
// SVG, DXF, STL and STEP. The menu (or key) asks for the file (`files.chooseImport`); a file
// dragged over the window shows the drop overlay ("Drop SVG, DXF, STL or STEP") and a drop hands
// its path over. Both switch to Design mode and land here as the UI store's `importRequest`;
// the extension decides the flow: a drawing (SVG, DXF) opens the drawing import's options step
// (`useSvgImport`, the Shapes dialog's flow), a model (STL, STEP) the model import
// (`useModelImport`). The import goes into the part Design shows; without a part it asks to set
// up the stock first. A DWG or another file is refused with what to do instead. The file's own
// bytes are checked by the import commands (a DXF that is not one, a STEP without its header).
// Doc: docs/modes/import.md#ui, docs/conventions/ui.md#import-files-v06-im9
import { useEffect, useRef, useState } from 'react'
import type { ProjectDoc } from '../../../../core/project/document'
import { importMessages } from '../../messages/import'
import { useShell, useUi } from '../../shell/ShellContext'
import { Button, Dialog, Icon } from '../../ui'
import styles from './ImportHost.module.css'
import { fileName, useModelImport } from './ModelImportDialog'
import type { DesignPart } from './model'
import { useSvgImport } from './ShapeList'
import { useDesignPartOf } from './useDesign'

const t = importMessages

/** What File › Import… does with a path, by its extension. */
export type ImportKind = 'drawing' | 'model' | 'dwg' | 'other'

export function importKindOf(path: string): ImportKind {
  const ext = /\.([^./\\]+)$/.exec(path)?.[1]?.toLowerCase()
  if (ext === 'svg' || ext === 'dxf') return 'drawing'
  if (ext === 'stl' || ext === 'step' || ext === 'stp') return 'model'
  return ext === 'dwg' ? 'dwg' : 'other'
}

/** A drag that carries files (not text or a link). */
const carriesFiles = (e: DragEvent) => e.dataTransfer?.types.includes('Files') === true

/**
 * The window's import host: mounted with a project (ModeDialogs), whichever mode is shown, so a
 * drop works from Plan and Run too.
 */
export function ImportHost({ doc }: { doc: ProjectDoc }): React.JSX.Element {
  const part = useDesignPartOf(doc)
  const { bridge } = useShell()
  const request = useUi((s) => s.importRequest)
  const requestImport = useUi((s) => s.requestImport)
  const setMode = useUi((s) => s.setMode)
  const setDialog = useUi((s) => s.setDesignDialog)
  const [path, setPath] = useState<{ path: string; at: number } | null>(null)
  const [refusal, setRefusal] = useState<{ kind: 'noPart' | 'dwg' | 'other'; path: string } | null>(
    null,
  )
  const dragging = useDropTarget((file) => {
    setMode('design')
    requestImport({ path: file })
  }, bridge.files.pathOf)

  // the request: ask for the file when it has none, then route it (once per request)
  const handled = useRef(0)
  useEffect(() => {
    if (request === null || request.at === handled.current) return
    handled.current = request.at
    requestImport(null)
    void (async () => {
      const chosen = request.path ?? (await bridge.files.chooseImport())
      if (chosen === null) return
      const kind = importKindOf(chosen)
      if (kind === 'dwg' || kind === 'other') return setRefusal({ kind, path: chosen })
      if (part === undefined) return setRefusal({ kind: 'noPart', path: chosen })
      setPath({ path: chosen, at: request.at })
    })()
  }, [request, requestImport, bridge, part])

  return (
    <>
      {dragging ? <DropOverlay /> : null}
      {part === undefined ? null : (
        // no key: a model import that makes new parts shows them, and its dialog stays open
        <PartImports part={part} request={path} onDone={() => setPath(null)} />
      )}
      {refusal === null ? null : (
        <Refusal
          kind={refusal.kind}
          name={fileName(refusal.path)}
          onClose={() => setRefusal(null)}
          onSetUp={() => {
            setRefusal(null)
            setMode('design')
            setDialog('stock')
          }}
        />
      )}
    </>
  )
}

/** The flows of one part; a new request starts the matching one. */
function PartImports({
  part,
  request,
  onDone,
}: {
  part: DesignPart
  request: { path: string; at: number } | null
  onDone: () => void
}): React.JSX.Element {
  const drawing = useSvgImport(part)
  const model = useModelImport(part)
  const started = useRef<number | null>(null)
  useEffect(() => {
    if (request === null || started.current === request.at) return
    started.current = request.at
    if (importKindOf(request.path) === 'drawing') drawing.startWith(request.path)
    else model.start(request.path)
    onDone()
  })
  return (
    <>
      {drawing.dialog}
      {model.dialog}
    </>
  )
}

/**
 * Window-wide drag and drop of files: `dragging` while a file is over the window; a drop of one
 * file with a local path calls `onDrop` with it. Every file drag is taken (so a drop never makes
 * the window navigate to the file).
 */
export function useDropTarget(
  onDrop: (path: string) => void,
  pathOf: (file: File) => string,
): boolean {
  const [dragging, setDragging] = useState(false)
  const latest = useRef({ onDrop, pathOf })
  useEffect(() => {
    latest.current = { onDrop, pathOf }
  })
  useEffect(() => {
    // enter/leave fire per element: count them, so moving across children keeps the overlay
    let depth = 0
    const enter = (e: DragEvent) => {
      if (!carriesFiles(e)) return
      e.preventDefault()
      depth++
      setDragging(true)
    }
    const over = (e: DragEvent) => {
      if (!carriesFiles(e)) return
      e.preventDefault()
      if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy'
    }
    const leave = (e: DragEvent) => {
      if (!carriesFiles(e)) return
      depth = Math.max(0, depth - 1)
      if (depth === 0) setDragging(false)
    }
    const drop = (e: DragEvent) => {
      if (!carriesFiles(e)) return
      e.preventDefault()
      depth = 0
      setDragging(false)
      const file = e.dataTransfer?.files[0]
      if (file === undefined) return
      const path = latest.current.pathOf(file)
      if (path.length > 0) latest.current.onDrop(path)
    }
    window.addEventListener('dragenter', enter)
    window.addEventListener('dragover', over)
    window.addEventListener('dragleave', leave)
    window.addEventListener('drop', drop)
    return () => {
      window.removeEventListener('dragenter', enter)
      window.removeEventListener('dragover', over)
      window.removeEventListener('dragleave', leave)
      window.removeEventListener('drop', drop)
    }
  }, [])
  return dragging
}

function DropOverlay(): React.JSX.Element {
  return (
    <div className={styles['overlay']} data-testid="drop-overlay">
      <div className={styles['card']} role="status">
        <Icon name="import" />
        <p className={styles['title']}>{t.drop}</p>
        <p className={styles['hint']}>{t.dropHint}</p>
      </div>
    </div>
  )
}

function Refusal({
  kind,
  name,
  onClose,
  onSetUp,
}: {
  kind: 'noPart' | 'dwg' | 'other'
  name: string
  onClose: () => void
  onSetUp: () => void
}): React.JSX.Element {
  const noPart = kind === 'noPart'
  return (
    <Dialog
      open
      onOpenChange={(o) => {
        if (!o) onClose()
      }}
      title={noPart ? t.noPart.title : t.unsupported.title}
      description={
        noPart
          ? t.noPart.description
          : kind === 'dwg'
            ? t.unsupported.dwg(name)
            : t.unsupported.other(name)
      }
      footer={
        noPart ? (
          <>
            <Button onClick={onClose}>{t.noPart.cancel}</Button>
            <Button variant="primary" icon={<Icon name="stock" />} onClick={onSetUp}>
              {t.noPart.setUp}
            </Button>
          </>
        ) : (
          <Button onClick={onClose}>{t.unsupported.close}</Button>
        )
      }
    />
  )
}
