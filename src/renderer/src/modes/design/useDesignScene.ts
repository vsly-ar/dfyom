// The design scene of the shared viewport (task 3.6): the part's last good mesh and the stock,
// the evaluation status (outdated tint after 300 ms), the selection (synced with navigator and
// inspector), the live outline of the selected operation while pending (in its face frame), the
// error marker at the failing operation, pick mode for the inspector's fields (normal glyphs on
// every eligible face), and for the selected operation its face-frame axes (task F1) and anchor
// marker (task F2), and the visible references as ghosts (task R3); named and rotated shapes'
// outlines through the renderer's 2D port (task U1); while the Reference panel is open, Fit mode's
// preview placement and "See through stock" (dogfood DF2, DF5); a selected face (DF22): a stock
// face click, or a double click or Alt+click on a floor, selects it, drawn selected with its face-frame axes; a split
// source's exploded preview while its part inspector shows (split parts 4a polish); the part at the
// selected step, or before the item something is picked for (DF1126, useDesignStep.ts).
// Doc: docs/conventions/ui.md#selection-and-picking, #evaluation-status-pending-outdated-failed,
// #design-and-plan-controls-v02, #reference-ghost-v02, #reference-panel-hardening-df2df8
import { useCallback, useEffect, useMemo } from 'react'
import { isDisabled, operationOfSurface } from '../../../../core/design/disabled'
import { partGeometryInput } from '../../../../core/design/load'
import { neighbourRects } from '../../../../core/design/shared-stock'
import { operationsUsingShape } from '../../../../core/design/shape-users'
import { patternFacts } from '../../../../core/design/pattern/pattern'
import { placedBox } from '../../../../core/design/reference'
import { DIRECTION_LABEL, faceFrame, toPartFrame } from '../../../../core/geometry/face'
import { unapplyPlacement, type PartGeometryInput } from '../../../../core/geometry/model'
import { useRegion2d, useSettings, useUi } from '../../shell/ShellContext'
import { snapGridMm } from '../../viewport/snap'
import { bareLength, frameArg, frameRect, frameSizeText } from './part-frame'
import { designMessages } from '../../messages/design'
import { referenceMessages } from '../../messages/reference'
import type { OutlineLoop, PartFrameView, ViewportProps } from '../../viewport'
import { disabledOf, failingOperation, itemName, surfaceLabel } from './model'
import {
  anchorPoint,
  frameAxes,
  markerPoint,
  operationFace,
  operationOutline,
  lineMergeLoops,
  findingRings,
  edgeLoops,
  patternGuideLoops,
  facingRegionGuide,
  runOutSides,
  surfaceAxes,
} from './outline'
import { placesShape } from './operation-shape'
import { clickedFace, faceSelectionId, selectedFace } from './face-selection'
import { overlayView } from './reference-overlay'
import { ghostMatrix, referencePlacement, sectionMatrix, stockSizeOf } from './reference-view'
import { useTabMarkers } from './useTabMarkers'
import { useOperationDrag } from './useOperationDrag'
import { useEdgeSideArrow } from './useEdgeSideArrow'
import { NO_SURFACES, useCornerPick } from './useCornerPick'
import { useEdgePick } from './useEdgePick'
import { useEdgeSelect } from './useEdgeSelect'
import { useReferenceCompare } from './useReferenceCompare'
import { deviationView, worstRegion } from './reference-compare-state'
import { lengthSource } from './reference-view'
import { designWarningCount } from './design-warnings'
import { outlineOnlyOperations } from './feature-view'
import { chamferFindingPoints } from './chamfer-view'
import { useClonesScene } from './useClonesScene'
import { useDesignMulti } from './MultiSelection'
import { isSelectedOwner } from '../../viewport/colours'
import { useDesignStep, useFilterEdges, useLaterEdges } from './useDesignStep'
import { useSplitScene } from './useSplitScene'
import { selectedSide, sideUp } from './sides'
import { slotDimension } from './slot-dimension'
import { constructionOverlays } from './construction-view'
import { angleText, fallText, planeAngle, planeOverlays } from './plane-view'
import { shownSheets, slopeSheets } from './plane-sheets'
import { instanceId, instanceOfOperation } from './clones-view'
import {
  useDesignEvaluation,
  useDesignPart,
  useDesignReferences,
  useDesignSelection,
  useDesignWarnings,
  useCommand,
} from './useDesign'
import { maxOf, minOf } from '../../../../shared/long-arrays'

/** EB4: the Edges filter picks no surface. */

export type SceneProps = Omit<ViewportProps, 'className' | 'mousePreset'>

/** `active`: Design is the mode shown; Run and Plan take the finished part and the stock from here. */
export function useDesignScene(active: boolean): SceneProps {
  const part = useDesignPart()
  const evaluation = useDesignEvaluation(part)
  const { warnings } = useDesignWarnings(part)
  const [selected, select] = useDesignSelection()
  // DF135: a multi-selection draws every selected item selected, without one item's overlays
  const multi = useDesignMulti(part)
  const pick = useUi((s) => s.pick)
  // EB4: the Edges selection filter (null: off)
  const edgeFilterOn = useUi((s) => s.edgeSelection !== null)
  const setEdgeFilter = useUi((s) => s.setEdgeFilter)
  const rotationGuide = useUi((s) => s.rotationGuide)
  const snapOn = useUi((s) => s.snapOn)
  const setPick = useUi((s) => s.setPick)
  // DF1126: the step drawn (undefined: the finished part)
  const at = useDesignStep(part, evaluation, selected, multi, active)
  const mesh = at?.picture.drawn?.mesh ?? evaluation?.mesh ?? null
  // a design that failed still draws the steps before the operation that fails
  const status =
    at === undefined || evaluation === undefined || evaluation.status === 'pending'
      ? (evaluation?.status ?? 'pending')
      : at.picture.state
  const references = useDesignReferences(part)
  const preview = useUi((s) => s.referencePreview)
  const panel = useUi((s) => s.referencePanel)
  const seeThroughStock = useUi((s) => s.seeThroughStock)
  // named and rotated shapes are placed through the renderer's 2D port (task U1)
  const port = useRegion2d()

  // DF1188: the drawn part's geometry, for the coordinate tool's exact edges
  const doc = part?.doc
  const drawnId = part?.dto.id
  const geometry = useCallback(
    () =>
      doc === undefined || drawnId === undefined
        ? undefined
        : partGeometryInput(doc, drawnId, port).mapOr<PartGeometryInput | undefined>(
            undefined,
            (g) => g,
          ),
    [doc, drawnId, port],
  )

  const ghosts = useMemo(
    () =>
      references.flatMap(({ ref, visible, mesh }) => {
        const p = preview?.referenceId === ref.id ? preview.placement : referencePlacement(ref)
        if (!visible || mesh?.status !== 'done' || p === undefined) return []
        const matrix = ghostMatrix(ref.asset.bounds, p)
        const box = placedBox(ref.asset.bounds, p)
        return [
          {
            id: ref.id,
            positions: mesh.positions,
            edges: mesh.edges,
            matrix,
            box: {
              min: [box.min.x, box.min.y, box.min.z] as const,
              max: [box.max.x, box.max.y, box.max.z] as const,
            },
          },
        ]
      }),
    [references, preview],
  )
  // the Reference panel's section loops, sharp corners and hovered level on the ghost (DF60)
  const overlayState = useUi((s) => s.referenceOverlay)
  const referenceOverlay = useMemo(() => {
    const stockSize = part === undefined ? undefined : stockSizeOf(part)
    if (!panel || preview !== null || overlayState === null || stockSize === undefined) return null
    const r = references.find((x) => x.ref.id === overlayState.referenceId)
    const p = r === undefined ? undefined : referencePlacement(r.ref)
    if (r === undefined || !r.visible || r.mesh?.status !== 'done' || p === undefined) return null
    const matrix = ghostMatrix(r.ref.asset.bounds, p)
    return overlayView(overlayState, stockSize, {
      positions: r.mesh.positions,
      matrix,
      faceMatrix: sectionMatrix(matrix, faceFrame(overlayState.direction, stockSize)),
    })
  }, [panel, preview, overlayState, part, references])
  // UXD-03: the Slopes group asks for a face of the ghost
  const pickingFace = pick === null && referenceOverlay?.facePick != null
  const sectionSummary =
    referenceOverlay === null || overlayState?.loops == null
      ? undefined
      : referenceMessages.tools.viewportSection(
          overlayState.loops.length,
          referenceOverlay.corners.length,
        )
  const holeCount = referenceOverlay === null ? 0 : (overlayState?.holes?.length ?? 0)
  const overlaySummary =
    holeCount === 0
      ? sectionSummary
      : [sectionSummary, referenceMessages.tools.viewportHoles(holeCount)]
          .filter((x) => x !== undefined)
          .join(' ')
  // the compare overlay (DF60 P5): runs while on, drawn on the mesh it measured
  useReferenceCompare(part?.dto.id, evaluation, references)
  const compare = useUi((s) => s.referenceCompare)
  const compareResult = useUi((s) => s.compareResult)
  const compareRegion = useUi((s) => s.compareRegion)
  const viewportFocus = useUi((s) => s.viewportFocus)
  const shownPositions = evaluation?.mesh?.positions
  const deviation = useMemo(
    () =>
      compare === null
        ? null
        : deviationView(compareResult, compare.threshold, shownPositions, compareRegion),
    [compare, compareResult, shownPositions, compareRegion],
  )
  const compareSummary = useMemo(() => {
    const r = compareResult.result
    if (compare === null || r === undefined || part === undefined) return undefined
    const L = (mm: number) => lengthSource(mm, part.units)
    const worst = worstRegion(r)
    const op =
      worst === undefined
        ? undefined
        : part.dto.operations.find((o) => o.id === worst.operationIds[0])?.name
    return referenceMessages.compare.viewport(
      r.regions.length + (r.more ?? 0),
      L(r.threshold),
      worst === undefined
        ? undefined
        : { dev: L(worst.maxDev), kind: worst.kind, ...(op === undefined ? {} : { op }) },
    )
  }, [compare, compareResult, part])
  const referenceSummary = references
    .filter((r) => r.visible)
    .map((r) =>
      referenceMessages.viewport(
        r.ref.name,
        r.mesh?.status === 'done' ? 'done' : r.mesh?.status === 'failed' ? 'failed' : 'loading',
      ),
    )

  const stock = useMemo(() => {
    const s = part?.loaded?.stock
    return s === undefined
      ? null
      : {
          min: [0, 0, -s.thickness.canonical] as const,
          max: [s.length.canonical, s.width.canonical, 0] as const,
        }
  }, [part])

  // PF2: a framed part's frame: outlined, the waste tinted; handles while the part itself is
  // selected (nothing else, no pick, no panel) and its frame may move (no cut marks, no piece)
  const call = useCommand()
  const gridSetting = useSettings((s) => s.settings.snapGrid)
  const announceUi = useUi((s) => s.announce)
  const framePart = part?.loaded
  // PF5: a part on a shared stock without a frame of its own is drawn as the whole stock, so its
  // neighbours show (and it can be resized off them)
  const rect = useMemo(() => {
    if (framePart === undefined) return undefined
    const own = frameRect(framePart.part.frame, framePart.stock)
    if (own !== undefined || framePart.neighbours === undefined) return own
    const st = framePart.stock
    return { x: 0, y: 0, length: st.length.canonical, width: st.width.canonical }
  }, [framePart])
  const frameEditable =
    selected === null &&
    multi === null &&
    pick === null &&
    !edgeFilterOn &&
    !panel &&
    part !== undefined &&
    part.dto.derivedFrom === undefined &&
    (part.dto.alreadyCut?.length ?? 0) === 0
  const partId = part?.dto.id
  const units = part?.units ?? 'mm'
  const partFrame = useMemo((): PartFrameView | null => {
    if (rect === undefined || framePart === undefined || partId === undefined) return null
    const st = framePart.stock
    const L = st.length.canonical
    const W = st.width.canonical
    return {
      stock: { length: L, width: W, thickness: st.thickness.canonical },
      rect,
      ...(framePart.neighbours === undefined
        ? {}
        : {
            // DIR1: and their copies beside their frames
            neighbours: framePart.neighbours.flatMap((n) =>
              neighbourRects([n], port).map((r) => ({ id: n.id, name: n.name, rect: r })),
            ),
          }),
      editable: frameEditable,
      grid: snapOn ? snapGridMm(gridSetting, units) : null,
      onCommit: (d) =>
        call('design.part.update', { partId, frame: frameArg(d, L, W, units) }).then((r) => {
          if (!r.ok) announceUi(r.error.message)
          return r.ok
        }),
      labels: {
        grips: designMessages.partFrame.grips,
        chip: (d) =>
          designMessages.partFrame.chip(
            frameSizeText(d, units),
            d.centred ? undefined : `X ${bareLength(d.x, units)} Y ${bareLength(d.y, units)}`,
          ),
      },
    }
  }, [rect, framePart, partId, frameEditable, snapOn, gridSetting, units, call, announceUi, port])

  const ops = part?.loaded?.part.operations
  // DF106: a disabled item is not in the 3D view: no outline, axes, tab markers or clones
  const shown =
    selected !== null && part !== undefined && isDisabled(disabledOf(part), selected)
      ? null
      : selected
  // a selected pattern shows its pocket's outline (the cells) and its area dashed (patterns P2),
  // with the cells left out at the border as dashed ghosts and a ring at the thinnest web (P5)
  const pattern = part?.dto.features?.find((f) => f.id === shown && f.kind === 'pattern')
  // a selected engraved pattern shows its owned Line (its grooves and thin-wall rings)
  const engraving = part?.dto.features?.find((f) => f.id === shown && f.kind === 'engraving')
  // a selected text shows the operation that cuts its letters
  const text = part?.dto.features?.find((f) => f.id === shown && f.kind === 'text')
  // DF1190: the selected pocket's handles while Ctrl is held
  const operationDrag = useOperationDrag(
    part,
    multi === null && pick === null && !edgeFilterOn && !panel ? shown : null,
    snapOn ? snapGridMm(gridSetting, units) : null,
  )
  const selectedOp = ops?.find(
    (o) =>
      o.id === shown ||
      (pattern !== undefined &&
        (o.id === `${pattern.id}_pocket` || o.id === `${pattern.id}_line`)) ||
      (engraving !== undefined && o.id === `${engraving.id}_line`) ||
      (text !== undefined && (o.id === `${text.id}_line` || o.id === `${text.id}_pocket`)),
  )
  const dto = part?.dto
  const outlineOnly = useMemo(() => outlineOnlyOperations(dto), [dto])
  // `dfm.lineMerge` of the selected Line: its places (face frame u, v pairs)
  const mergeWarning =
    selectedOp?.kind === 'line'
      ? warnings.find((w) => w.code === 'dfm.lineMerge' && w.operation === selectedOp.id)
      : undefined
  const mergePoints = mergeWarning?.params['points']
  const merge = Array.isArray(mergePoints) ? (mergePoints as readonly number[]) : undefined
  // edge chamfers E3: the selected chamfer's `dfm.chamferMeets` / `dfm.chamferIncomplete` markers
  const chamferPointsKey =
    selectedOp?.kind === 'chamfer' ? chamferFindingPoints(warnings, selectedOp.id).join(',') : ''
  const chamferPoints = useMemo(
    () => (chamferPointsKey === '' ? undefined : chamferPointsKey.split(',').map(Number)),
    [chamferPointsKey],
  )
  const overlays = useMemo(() => {
    if (selectedOp === undefined || part?.loaded === undefined || part.table === undefined)
      return null
    const s = part.loaded.stock
    const table = part.table
    const axes = frameAxes(selectedOp, s, table)
    const face = operationFace(selectedOp, s, table)
    const outline = operationOutline(
      selectedOp,
      s,
      table,
      port === undefined ? undefined : { port, shapes: part.loaded.part.shapes },
      part.loaded.part.operations,
    )
    // the placed shape's bounding box in the face frame (what the anchor refers to, task U2)
    let guide: readonly OutlineLoop[] | null = null
    if (pattern !== undefined && port !== undefined) {
      const facts = patternFacts(pattern.id, part.dto.shapes ?? [], port)
      // the area, the ghosts left out at the border and the thinnest web's ring (P2, P5)
      if (facts !== undefined) guide = patternGuideLoops(selectedOp, s, table, facts)
    } else if (selectedOp.kind === 'facing' && selectedOp.region !== undefined) {
      // DF145: a region facing's open sides dashed (the rows run off the stock there)
      guide = facingRegionGuide(
        selectedOp,
        s,
        table,
        port === undefined ? undefined : { port, shapes: part.loaded.part.shapes },
      )
    } else if (merge !== undefined) {
      // engraved patterns: a dashed ring at each place two grooves leave a thin wall
      guide = lineMergeLoops(selectedOp, s, table, merge)
    } else if (rotationGuide === selectedOp.id && outline.length > 0) {
      const top = outline[0]!.map((p) => unapplyPlacement(face.frame, p))
      const us = top.map((p) => p[0])
      const vs = top.map((p) => p[1])
      const w = top[0]![2]
      const [u0, u1, v0, v1] = [minOf(us), maxOf(us), minOf(vs), maxOf(vs)]
      guide = [
        [
          [u0, v0],
          [u1, v0],
          [u1, v1],
          [u0, v1],
        ].map(([u, v]) => toPartFrame(face.frame, [u!, v!, w])),
      ]
    }
    // DF1196: a slope that runs out in its surface cuts nothing before the run-out line: dashed
    const sides = runOutSides(selectedOp, s, table, outline)
    return {
      outline: sides?.cut ?? outline,
      guide: sides === undefined ? guide : [...(guide ?? []), ...sides.air],
      frame: { ...axes, labels: designMessages.inspector.frameAxes },
      anchor: anchorPoint(selectedOp, s, table),
      describe: designMessages.selectionSummary({
        name: selectedOp.name,
        on: surfaceLabel(part.dto, selectedOp.on),
        anchor: placesShape(selectedOp)
          ? designMessages.anchorPoint(face.direction, selectedOp.shape.anchor)
          : undefined,
      }),
    }
  }, [selectedOp, part, port, rotationGuide, pattern, merge])
  // edge chamfers E3: a `--warning` ring at each of the selected chamfer's finding markers
  const findings = useMemo(() => {
    if (
      chamferPoints === undefined ||
      selectedOp === undefined ||
      part?.loaded === undefined ||
      part.table === undefined
    )
      return null
    return findingRings(selectedOp, part.loaded.stock, part.table, chamferPoints)
  }, [chamferPoints, selectedOp, part])
  // DF119 H3 follow-up: a selected slotted Bolt hole's centre line and travel dimension
  const hole = part?.dto.features?.find((f) => f.id === shown && f.kind === 'hole')
  const slot = useMemo(() => {
    if (hole === undefined || part?.loaded === undefined || part.table === undefined) return null
    const on = (hole as { on?: string }).on ?? 'stock.top'
    const d = slotDimension(hole.id, on, part.loaded.part.operations, part.loaded.stock, part.table)
    return d === null ? null : { ...d, label: lengthSource(d.travel, part.units) }
  }, [hole, part])
  // a selected face (DF22): its face frame axes, its name in the summary
  const face = selectedFace(part, selected)
  const faceId = face?.id
  const faceOverlay = useMemo(() => {
    if (faceId === undefined || part?.loaded === undefined || part.table === undefined) return null
    return {
      ...surfaceAxes(faceId, part.loaded.stock, part.table),
      labels: designMessages.inspector.frameAxes,
    }
  }, [faceId, part])
  // SM-10e: the part's planes, translucent; the selected one with its angle. DF890: a plane sloped
  // floors use is drawn through a slope (the selected one's, else the first; all of the selected
  // plane's, up to 4)
  // DF1189: hidden by the Planes header's eye, but not while a field picks a plane
  const planesShown = useSettings((s) => s.settings.showPlanes)
  const planePick = part?.dto.planes?.some((p) => pick?.eligible.has(p.id) === true) === true
  const showPlanes = planesShown || planePick
  const planes = useMemo(() => {
    const size = part === undefined ? undefined : stockSizeOf(part)
    if (
      !showPlanes ||
      part === undefined ||
      size === undefined ||
      (part.dto.planes ?? []).length === 0
    )
      return null
    const sheets = slopeSheets(part, port)
    return (part.dto.planes ?? []).flatMap((p) =>
      planeOverlays(
        p,
        size,
        faceId === p.id,
        shownSheets(sheets.get(p.id) ?? [], shown, faceId === p.id),
      ),
    )
  }, [part, faceId, port, shown, showPlanes])
  const selectedPlane = part?.dto.planes?.find((p) => p.id === faceId)
  const selectedDto = part?.dto.operations.find((o) => o.id === shown)
  const tabs = useTabMarkers(part, selectedDto)
  // DF147 SL4 follow-up: a selected one-sided chamfer's side arrow, a click keeps a side
  const edgeSide = useEdgeSideArrow(part, selectedDto)
  const clones = useClonesScene(part, shown, warnings, multi?.ids ?? null)
  const multiAlso = useMemo(() => {
    if (multi === null || part === undefined) return null
    const ids = new Set(multi.ids)
    const off = disabledOf(part)
    return new Set(
      part.dto.operations
        .filter(
          (o) =>
            !isDisabled(off, o.id) &&
            (ids.has(o.id) ||
              (o.featureId !== undefined && ids.has(o.featureId)) ||
              multi.ids.some((x) => isSelectedOwner(o.id, x))),
        )
        .map((o) => o.id),
    )
  }, [multi, part])
  // the exploded split preview while the part inspector (its Split section) shows (4a polish)
  const clonesDraft = useUi((s) => s.clonesDraft)
  const splitScene = useSplitScene(
    part,
    selected === null &&
      multi === null &&
      !panel &&
      pick === null &&
      !edgeFilterOn &&
      compare === null &&
      clonesDraft === null,
    warnings,
  )
  const announcement = useUi((s) => s.announcement)
  // DF94: the operations using the shape the Shape Editor window shows, tinted (selection wins)
  const edited = useUi((s) => s.editedShape)
  const editedUsers = useMemo(() => {
    if (edited?.shapeId == null || part === undefined || edited.partId !== part.dto.id) return null
    const ids = operationsUsingShape(part.dto, edited.shapeId)
    return ids.length === 0 ? null : new Set(ids)
  }, [edited, part])
  const editedName = part?.dto.shapes?.find((s) => s.id === edited?.shapeId)?.name

  // DF118 V3: construction surfaces (construction-surfaces.md#ui) – in pick mode the eligible ones,
  // pickable; else those the selected operation refers to, as a read-out
  const patches = evaluation?.mesh?.construction
  const drawnSurfaces = useMemo(() => new Set(mesh?.surfaces), [mesh])
  const eligible = pick?.eligible
  // the On list's highlighted option (DF118 follow-up): its surface highlighted as on hover, a
  // construction surface by its outline (added while it is not shown already)
  const highlight = useUi((s) => s.surfaceHighlight)
  const construction = useMemo(() => {
    const size = part === undefined ? undefined : stockSizeOf(part)
    if (patches === undefined || size === undefined) return null
    // DF1126: a surface only a later operation cuts away is still there at an earlier step
    const gone = patches.filter((c) => !drawnSurfaces.has(c.surface))
    if (eligible !== undefined)
      return constructionOverlays(
        patches,
        size,
        new Set(gone.map((c) => c.surface).filter((x) => eligible.has(x))),
        true,
      )
    const own = new Set(
      part?.dto.operations.filter((o) => o.id === shown || o.featureId === shown).map((o) => o.id),
    )
    const refs = gone
      .filter((c) => c.referencedBy.some((r) => own.has(r.operationId)) || c.surface === highlight)
      .map((c) => c.surface)
    return refs.length === 0 ? null : constructionOverlays(patches, size, new Set(refs), false)
  }, [drawnSurfaces, patches, part, eligible, shown, highlight])
  const constructionSummary =
    construction === null || eligible !== undefined || part === undefined
      ? undefined
      : construction
          .map((o) =>
            designMessages.construction.summary(
              surfaceLabel(part.dto, o.surface),
              (patches?.find((c) => c.surface === o.surface)?.consumedBy ?? []).map((id) =>
                itemName(part.dto, id),
              ),
            ),
          )
          .join(' ')

  // EB3 Pick edges: an edge break's loops, toggled by clicks
  const edgePick = useEdgePick(
    part,
    selected,
    at?.picture.edges,
    useLaterEdges(part, evaluation, pick?.edgeBreak, !active),
  )
  // corner reliefs: the corners of a pocket or profile, toggled by clicks (corner-reliefs.md § UI)
  const cornerPick = useCornerPick(part, selected)
  // EB4: the Edges filter's loops, selected by clicks (a field's pick wins while it lasts)
  const edgeSelect = useEdgeSelect(part, useFilterEdges(part, evaluation, !active))
  // edge chamfers E3: an edge pick draws each candidate operation's edge loops, not its surfaces
  const byEdge = pick?.byEdge === true
  const pickEdges = useMemo(() => {
    if (!byEdge || eligible === undefined || part?.loaded === undefined || !part.table)
      return undefined
    const owners = new Set([...eligible].map((s) => s.slice(0, s.indexOf('.'))))
    const ctx = port === undefined ? undefined : { port, shapes: part.loaded.part.shapes }
    const s = part.loaded.stock
    const table = part.table
    return part.loaded.part.operations
      .filter((o) => owners.has(o.id))
      .map((o) => ({ operation: o.id, loops: edgeLoops(o, s, table, ctx) }))
  }, [byEdge, eligible, part, port])

  // DF1126: at the step before the chamfer, an edge's operation may have surfaces the finished part
  // has not
  const eligibleSurfaces = useMemo(() => {
    if (!byEdge || eligible === undefined) return undefined
    const owners = new Set([...eligible].map(operationOfSurface))
    return new Set([
      ...eligible,
      ...[...drawnSurfaces].filter((s) => owners.has(operationOfSurface(s))),
    ])
  }, [byEdge, eligible, drawnSurfaces])

  // DF234 LZ7: every mark the laser draws, on its face in `--laser` (design-mark.md § UI)
  const marksCut = at?.step.marks
  const laserMarks = useMemo(() => {
    if (part?.loaded === undefined || part.table === undefined) return null
    const off = disabledOf(part)
    const s = part.loaded.stock
    const table = part.table
    const ctx = port === undefined ? undefined : { port, shapes: part.loaded.part.shapes }
    const loops = part.loaded.part.operations
      .filter((o) => o.kind === 'mark' && !isDisabled(off, o.id) && marksCut?.has(o.id) !== false)
      .flatMap((o) => operationOutline(o, s, table, ctx))
    return loops.length === 0 ? null : loops
  }, [part, port, marksCut])

  // DF1359: a surface finish has no solid to colour: the selected one's outline stays drawn, the
  // others' shapes are dashed on their face (docs/modes/surface-finish.md#ui)
  const finishes = useMemo(() => {
    if (part?.loaded === undefined || part.table === undefined) return undefined
    const off = disabledOf(part)
    const { stock: s, part: loadedPart } = part.loaded
    const table = part.table
    const all = loadedPart.operations.filter(
      (o) => o.kind === 'surfaceFinish' && !isDisabled(off, o.id),
    )
    if (all.length === 0) return undefined
    const ctx = port === undefined ? undefined : { port, shapes: loadedPart.shapes }
    const loops = (o: (typeof all)[number]) =>
      operationOutline(o, s, table, ctx, loadedPart.operations)
    const others = all.filter(
      (o) => o.id !== selected && o.kind === 'surfaceFinish' && o.shape !== undefined,
    )
    return {
      chosen: all.filter((o) => o.id === selected).flatMap(loops),
      others: others.flatMap(loops),
    }
  }, [part, port, selected])
  const chosenFinish = finishes?.chosen.length ? finishes.chosen : null

  // DF1200: the selected item's side lies up, as in Plan; it stays up while a face or nothing is
  // selected (the part row turns the top up again)
  const turns = useSettings((s) => s.settings.turnToSide)
  const heldSide = useUi((s) => s.designSide)
  const holdSide = useUi((s) => s.setDesignSide)
  const sideKey = useMemo(
    () => (part === undefined || selected === null ? undefined : selectedSide(part, selected)?.key),
    [part, selected],
  )
  useEffect(() => {
    if (partId !== undefined && sideKey !== undefined) holdSide({ partId, side: sideKey })
  }, [partId, sideKey, holdSide])
  const upSide = sideKey ?? (heldSide?.partId === partId ? heldSide?.side : undefined)
  const up = useMemo(
    () => (!turns || part === undefined || upSide === undefined ? null : sideUp(part, upSide)),
    [turns, part, upSide],
  )

  const marker = useMemo(() => {
    if (status !== 'failed' || ops === undefined || part?.loaded === undefined || !part.table)
      return null
    const ids = ops.map((o) => o.id)
    const at =
      (evaluation?.error && failingOperation(evaluation.error, ids)) ?? selected ?? ids.at(-1)
    const op = ops.find((o) => o.id === at)
    return op === undefined ? null : markerPoint(op, part.loaded.stock, part.table, ops)
  }, [status, ops, part, evaluation, selected])

  return {
    mesh,
    geometry,
    partStep: at?.picture.drawn?.partStep ?? null,
    stock,
    partFrame,
    status,
    selectedOperation: selected,
    // while an edit is worked out, not while another step of the same part is
    outline:
      status === 'pending' && evaluation?.status === 'done' && at?.picture.outdated !== true
        ? null
        : (overlays?.outline ?? null),
    marker,
    frame: overlays?.frame ?? faceOverlay,
    selectedSurface: faceId ?? null,
    stockFaces: true,
    sideUp: up,
    anchor: overlays?.anchor ?? null,
    tabs,
    operationDrag,
    split: splitScene.split,
    guide:
      finishes === undefined || finishes.others.length === 0
        ? (overlays?.guide ?? clones.guide)
        : [...(overlays?.guide ?? clones.guide ?? []), ...finishes.others],
    findings,
    laserMarks,
    finishOutline: chosenFinish,
    construction,
    planes,
    highlight,
    clonePath: clones.clonePath,
    selectedAlso: multiAlso ?? clones.selectedAlso,
    tinted: editedUsers,
    outlineOnly,
    announcement,
    ghosts,
    referenceOverlay,
    deviation,
    focus: viewportFocus,
    slotDimension: slot,
    edgeSide,
    seeThrough: panel && seeThroughStock && ghosts.length > 0,
    snap: snapOn,
    ...(part === undefined ? {} : { units: part.units }),
    ...(part === undefined
      ? {}
      : {
          summary: [
            designMessages.viewportSummary({
              operations: part.dto.operations.length,
              warnings: designWarningCount(warnings, part).warnings,
              status,
            }),
            overlays?.describe,
            partFrame === null
              ? undefined
              : designMessages.partFrame.summary(
                  frameSizeText(partFrame.rect, part.units),
                  partFrame.editable,
                ),
            partFrame?.neighbours === undefined
              ? undefined
              : designMessages.partFrame.neighbours([
                  ...new Set(partFrame.neighbours.map((n) => n.name)),
                ]),
            slot === null ? undefined : designMessages.slotTravel(slot.label),
            editedUsers === null || editedName === undefined
              ? undefined
              : designMessages.editedShapeUsers(
                  editedName,
                  [...editedUsers].map((id) => itemName(part.dto, id)),
                ),
            merge === undefined ? undefined : designMessages.lineMergeRings(merge.length / 2),
            chamferPoints === undefined
              ? undefined
              : designMessages.chamferFindingRings(chamferPoints.length / 2),
            pickEdges === undefined
              ? undefined
              : designMessages.pickEdges(pickEdges.map((e) => itemName(part.dto, e.operation))),
            edgePick?.summary,
            cornerPick?.summary,
            pick === null ? edgeSelect?.summary : undefined,
            constructionSummary,
            face === undefined ? undefined : designMessages.face.summary(face.label),
            selectedPlane === undefined
              ? undefined
              : designMessages.planes.summary(
                  selectedPlane.name,
                  DIRECTION_LABEL[selectedPlane.face],
                  angleText(planeAngle(selectedPlane)),
                  fallText(selectedPlane),
                ),
            clones.summary,
            splitScene.summary,
            ...referenceSummary,
            overlaySummary,
            compareSummary,
          ]
            .filter(Boolean)
            .join(' '),
        }),
    // a clone instance's surface selects the instance, a second click its Clones; an owned
    // operation's second click selects its feature (ui.md § Feature selection in the viewport)
    onSelect: (target, modifiers) => {
      if (target === null) return select(null)
      // a stock face, or Alt+click (DF22) or a double click (DF1193) on a floor or tab top,
      // selects the face
      const clicked = clickedFace(
        part,
        target.surface,
        modifiers?.alt === true || modifiers?.double === true,
      )
      if (clicked !== undefined) return select(faceSelectionId(clicked.id))
      if (target.operation === 'stock') return select(null)
      const inst = part === undefined ? undefined : instanceOfOperation(part, target.operation)
      if (inst !== undefined) {
        const id = instanceId(inst.feature.id, inst.n)
        return select(selected === id ? inst.feature.id : id)
      }
      const owner = part?.dto.operations.find((o) => o.id === target.operation)?.featureId
      select(owner !== undefined && selected === target.operation ? owner : target.operation)
    },
    ...(part === undefined
      ? {}
      : { edgeFilter: { on: edgeFilterOn, onToggle: () => setEdgeFilter(!edgeFilterOn) } }),
    pick: pickingFace
      ? {
          eligible: NO_SURFACES,
          field: '',
          loops: { loops: [], onToggle: () => undefined },
          banner: referenceMessages.tools.slopes.banner,
        }
      : pick === null
        ? edgeSelect === undefined
          ? null
          : {
              eligible: NO_SURFACES,
              field: '',
              loops: edgeSelect.loops,
              banner: edgeSelect.banner,
            }
        : {
            eligible: eligibleSurfaces ?? pick.eligible,
            field: pick.field,
            noneFacing: pick.noneFacing,
            ...(pickEdges === undefined ? {} : { edges: pickEdges }),
            ...(edgePick === undefined ? {} : { loops: edgePick.loops, banner: edgePick.banner }),
            ...(cornerPick === undefined
              ? {}
              : { loops: cornerPick.loops, banner: cornerPick.banner }),
          },
    onPick: (target) => {
      pick?.onPick(target.surface)
      setPick(null)
    },
    onPickCancel: () =>
      pickingFace
        ? overlayState?.facePick?.onCancel()
        : pick === null
          ? edgeSelect?.escape()
          : setPick(null),
  }
}
