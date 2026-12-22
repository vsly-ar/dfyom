// The navigator's "Planes" group (stock model SM-10e): the part's user planes, each a row with its
// read-out ("15° · Front edge"); a click selects the plane (its inspector, its angle in the view),
// the row menu removes it (refused with the reason while operations stand on it; an undo toast).
// The header folds the list and its eye shows or hides every plane in the view, both remembered in
// the app settings (DF1189).
// Doc: docs/architecture/stock-model.md#sm-10e-implemented, docs/conventions/ui.md#planes-list-df1189
import { useId } from 'react'
import type { UserPlaneDTO } from '../../../../core/design/part.dto'
import { designMessages } from '../../messages/design'
import { useSettings, useUi } from '../../shell/ShellContext'
import {
  Icon,
  IconButton,
  Menu,
  PanelHeader,
  TruncatedText,
  useInspectorMemory,
  useRememberedGroup,
} from '../../ui'
import styles from './Design.module.css'
import { faceSelectionId } from './face-selection'
import type { DesignPart } from './model'
import { planeReadout } from './plane-view'
import { useCommand, useDesignSelection } from './useDesign'

const p = designMessages.planes

/** The fold's key in the app settings (`inspectorGroups`). */
const FOLD_KEY = 'navigator.planes'

/** The operations standing on a plane (on it or on a floor on it). */
export function planeUsers(part: DesignPart, planeId: string): number {
  const table = part.table
  return part.dto.operations.filter((o) => {
    const on = (o as { on?: string }).on
    return on !== undefined && table?.get(on).mapOr(false, (e) => e.plane === planeId) === true
  }).length
}

export function PlanesGroup({ part }: { part: DesignPart }): React.JSX.Element | null {
  const listId = useId()
  const open = useRememberedGroup(FOLD_KEY) ?? true
  const memory = useInspectorMemory()
  const shown = useSettings((s) => s.settings.showPlanes)
  const update = useSettings((s) => s.update)
  const planes = part.dto.planes ?? []
  if (planes.length === 0) return null
  return (
    <section aria-label={p.group}>
      <PanelHeader
        title={p.group}
        fold={{
          open,
          controls: listId,
          onOpenChange: (next) => memory.setGroup(FOLD_KEY, next),
        }}
        actions={
          <IconButton
            label={shown ? p.hide : p.show}
            icon={<Icon name={shown ? 'eye' : 'eye-off'} />}
            onClick={() => update({ showPlanes: !shown })}
          />
        }
      />
      <ul id={listId} className={styles['imports']} hidden={!open}>
        {planes.map((plane) => (
          <PlaneRow key={plane.id} part={part} plane={plane} />
        ))}
      </ul>
    </section>
  )
}

function PlaneRow({ part, plane }: { part: DesignPart; plane: UserPlaneDTO }): React.JSX.Element {
  const [selected, select] = useDesignSelection()
  const call = useCommand()
  const setRemovedToast = useUi((st) => st.setRemovedToast)
  const id = faceSelectionId(plane.id)
  const users = planeUsers(part, plane.id)
  const remove = async () => {
    const r = await call('design.plane.set', {
      partId: part.dto.id,
      planeId: plane.id,
      remove: true,
    })
    if (!r.ok) return
    if (selected === id) select(null)
    setRemovedToast(p.removed(plane.name))
  }
  return (
    <li className={styles['importRow']} data-plane-row={plane.id}>
      <Icon name="plane" />
      <button
        type="button"
        className={styles['planeButton']}
        aria-pressed={selected === id}
        onClick={() => select(id)}
      >
        <span className={styles['importText']}>
          <TruncatedText className={styles['importName']} full={plane.name}>
            {plane.name}
          </TruncatedText>
          <span className={styles['importMeta']}>{planeReadout(plane)}</span>
        </span>
      </button>
      <Menu
        label={p.rowMenu(plane.name)}
        items={[
          {
            label: p.remove,
            icon: <Icon name="delete" />,
            danger: true,
            disabledReason: users === 0 ? undefined : p.used(users),
            onSelect: () => void remove(),
          },
        ]}
      >
        <IconButton label={p.rowMenu(plane.name)} icon={<Icon name="more" />} />
      </Menu>
    </li>
  )
}
