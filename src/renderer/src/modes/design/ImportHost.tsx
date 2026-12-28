// File › Import… (Cmd/Ctrl+I) and drag and drop onto the project window (v0.6 IM9): one way in for
// SVG, DXF, STL and STEP. The menu (or key) asks for the file (`files.chooseImport`); a file
// dragged over the window shows the drop overlay ("Drop SVG, DXF, STL or STEP") and a drop hands
// its path over. Both switch to Design mode and land here as the UI store's `importRequest`;
// the extension decides the flow: a drawing (SVG, DXF) opens the drawing import's options step
// (`useSvgImport`, the Shapes dialog's flow), a model (STL, STEP) the model import
// (`useModelImport`). The import goes into the part Design shows. Without a part (UX audit 3 H1,
// the reference-first start) a model makes the part, named after the file with the last stock's
// material, and the model dialog sizes its stock to the model; a drawing opens the Stock dialog
// and goes on once the part is made. A DWG or another file is refused with what to do instead.
// The file's own bytes are checked by the import commands (a DXF that is not one, a STEP without
// its header).
// Doc: docs/modes/import.md#ui, docs/modes/reference-model.md#stock-to-model,
// docs/conventions/ui.md#import-files-v06-im9
import { useEffect, useRef, useState } from 'react'
import type { ProjectDoc, UnitSystem } from '../../../../core/project/document'
import type { AppSettings } from '../../../../shared/settings'
import { DEFAULT_STOCK_MATERIAL } from '../../library/form'
import { importMessages } from '../../messages/import'
import { useReplica, useShell, useUi } from '../../shell/ShellContext'
import { Button, Dialog, ErrorMessage, Icon, newGestureId } from '../../ui'
import { fileStem, importKindOf } from './import-kind'
import styles from './ImportHost.module.css'
import { fileName, useModelImport } from './ModelImportDialog'
import type { DesignPart } from './model'
import { useSvgImport } from './ShapeList'
import { DEFAULT_SIZE } from './StockSetup'
import { useCommand, useDesignPartOf } from './useDesign'

const t = importMessages

export { importKindOf, type ImportKind } from './import-kind'

/**
 * The part a reference-first start makes (UX audit 3 H1): named after the file, the last stock's
 * material (QoL DF366) on a placeholder block that the model dialog sizes to the model.
 */
export function freshPartArgs(
  path: string,
  units: UnitSystem,
  last: AppSettings['lastStock'],
): Record<string, unknown> {
  const material = last?.material ?? DEFAULT_STOCK_MATERIAL
  const [length, width, thickness] =
    last !== null && last.units === units ? last.size : DEFAULT_SIZE[units]
  return {
    name: fileStem(path),
    stock: { name: material.name, shape: 'block', length, width, thickness, material },
  }
}

/** A drag that carries files (not text or a link). */
const carriesFiles = (e: DragEvent) => e.dataTransfer?.types.includes('Files') === true

/**
 * The window's import host: mounted with a project (ModeDialogs), whichever mode is shown, so a
 * drop works from Plan and Run too.
 */
/** A routed import: the file, its request, and whether its part was made for it (H1). */
interface Routed {
  readonly path: string
  readonly at: number
  readonly fresh?: boolean
  /** DF593: the gesture that made the fresh part; a cancelled import cancels it (no trace). */
  readonly gesture?: string
}

export function ImportHost({ doc }: { doc: ProjectDoc }): React.JSX.Element {
  const part = useDesignPartOf(doc)
  const { bridge, settings } = useShell()
  const call = useCommand()
  const request = useUi((s) => s.importRequest)
  const requestImport = useUi((s) => s.requestImport)
  const setMode = useUi((s) => s.setMode)
  const setDialog = useUi((s) => s.setDesignDialog)
  const setDesignPart = useUi((s) => s.setDesignPart)
  const designDialog = useUi((s) => s.designDialog)
  const markStockOffered = useUi((s) => s.markStockOffered)
  const replica = useReplica()
  const key = replica.status === 'open' ? replica.key : null
  const [path, setPath] = useState<Routed | null>(null)
  // a drawing without a part: the Stock dialog first, then this (H1)
  const [pending, setPending] = useState<Routed | null>(null)
  const [refusal, setRefusal] = useState<{ kind: 'dwg' | 'other'; path: string } | null>(null)
  const [failed, setFailed] = useState<{
    path: string
    error: Parameters<typeof ErrorMessage>[0]['error']
  } | null>(null)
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
      if (part !== undefined) return setPath({ path: chosen, at: request.at })
      if (kind === 'drawing') {
        setPending({ path: chosen, at: request.at })
        setMode('design')
        return setDialog('stock')
      }
      // H1: a model makes its own part; the model dialog sizes the stock to it. DF593: the
      // Stock dialog does not offer itself meanwhile, and the part is a gesture a cancel undoes
      if (key !== null) markStockOffered(key)
      const gesture = newGestureId()
      const made = await call(
        'design.part.add',
        freshPartArgs(chosen, doc.unitSystem, settings.getState().settings.lastStock),
        { gesture },
      )
      if (!made.ok) return setFailed({ path: chosen, error: made.error })
      // the Stock dialog it may have been asked from: the model dialog takes over (DF1616)
      setDialog(null)
      setDesignPart((made.value as { partId: string }).partId)
      setPath({ path: chosen, at: request.at, fresh: true, gesture })
    })()
  }, [
    request,
    requestImport,
    bridge,
    part,
    call,
    doc.unitSystem,
    settings,
    setDesignPart,
    setMode,
    setDialog,
    key,
    markStockOffered,
  ])

  // the pending drawing goes on once the Stock dialog made the part; closing it drops it
  // (state adjusted while rendering, https://react.dev/learn/you-might-not-need-an-effect)
  if (pending !== null) {
    if (part !== undefined) {
      setPath(pending)
      setPending(null)
    } else if (designDialog === null) setPending(null)
  }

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
        />
      )}
      {failed === null ? null : (
        <Dialog
          open
          onOpenChange={(o) => {
            if (!o) setFailed(null)
          }}
          title={t.model.title(fileName(failed.path))}
          footer={<Button onClick={() => setFailed(null)}>{t.unsupported.close}</Button>}
        >
          <ErrorMessage error={failed.error} message={t.model.refused} />
        </Dialog>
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
  request: Routed | null
  onDone: () => void
}): React.JSX.Element {
  const drawing = useSvgImport(part)
  const model = useModelImport(part)
  const started = useRef<number | null>(null)
  useEffect(() => {
    if (request === null || started.current === request.at) return
    started.current = request.at
    if (importKindOf(request.path) === 'drawing') drawing.startWith(request.path)
    else
      model.start(request.path, {
        fresh: request.fresh === true,
        ...(request.gesture === undefined ? {} : { gesture: request.gesture }),
      })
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
}: {
  kind: 'dwg' | 'other'
  name: string
  onClose: () => void
}): React.JSX.Element {
  return (
    <Dialog
      open
      onOpenChange={(o) => {
        if (!o) onClose()
      }}
      title={t.unsupported.title}
      description={kind === 'dwg' ? t.unsupported.dwg(name) : t.unsupported.other(name)}
      footer={<Button onClick={onClose}>{t.unsupported.close}</Button>}
    />
  )
}
