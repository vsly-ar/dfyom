// Save as preset… (v0.7 PW12): the shown pass's values in use saved as a library cutting preset
// (`presetToSave`: ratios of the tool Ø, its params as entered), keyed to this tool, material and
// machine only when ticked. A name one of the library's presets of this pass type already has
// replaces it (`library.cuttingPreset.update`, revision + 1: passes that applied it show Preset
// changed). No sentence on screen: the description is read by screen readers only and the Name
// field's (i) explains what is saved (UI vision, docs/conventions/info-tips.md).
// Doc: docs/plans/proposal-plan-workbench.md#implementation-pw12
import { useState } from 'react'
import type { PresetPassType } from '../../../../../core/library/cutting-preset.dto'
import { presetToSave } from '../../../../../core/plan/passes/preset'
import type { FeedField, PassDTO, PlanDTO } from '../../../../../core/plan/plan.dto'
import type { UnitSystem } from '../../../../../core/project/document'
import type { PresetCandidate } from '../../../../../core/presets/candidate'
import type { AppErrorData } from '../../../../../shared/errors/app-error'
import { libraryMessages } from '../../../messages/library'
import { planMessages } from '../../../messages/plan'
import {
  Button,
  Checkbox,
  Dialog,
  DialogClose,
  ErrorMessage,
  Field,
  FieldInput,
  Icon,
} from '../../../ui'
import { useShell } from '../../../shell/ShellContext'
import { stockValues } from '../snapshot-values'

const w = planMessages.workbench
const m = w.savePreset

export function SavePresetDialog({
  plan,
  pass,
  passName,
  toolSnapshotId,
  values,
  provenance,
  library,
  units,
  onClose,
}: {
  plan: PlanDTO
  pass: PassDTO & { type: PresetPassType }
  passName: string
  toolSnapshotId: string | undefined
  values: Readonly<Partial<Record<FeedField, number>>>
  provenance: 'recommended' | 'user'
  library: readonly PresetCandidate[]
  units: UnitSystem
  onClose: () => void
}): React.JSX.Element {
  const { bridge } = useShell()
  const material = stockValues(plan)?.material
  const [name, setName] = useState(() =>
    m.defaultName(passName, material === undefined ? '' : libraryMessages.classes[material.class]),
  )
  const [exactTool, setExactTool] = useState(false)
  const [materialName, setMaterialName] = useState(false)
  const [machine, setMachine] = useState(false)
  const [failed, setFailed] = useState<AppErrorData | undefined>(undefined)
  const [busy, setBusy] = useState(false)
  const trimmed = name.trim()
  const same = library.find(
    (c) => c.name.trim().toLowerCase() === trimmed.toLowerCase() && c.key.passType === pass.type,
  )

  const save = async () => {
    const out = presetToSave({
      plan,
      name: trimmed,
      passType: pass.type,
      toolSnapshotId,
      values,
      params: pass.params,
      provenance,
      key: { exactTool, materialName, machine },
    })
    if (out === undefined) return
    setBusy(true)
    const r =
      same === undefined
        ? await bridge.call('library.cuttingPreset.add', { values: out, units })
        : await bridge.call('library.cuttingPreset.update', {
            id: same.id,
            revision: same.revision,
            values: out,
            units,
          })
    setBusy(false)
    if (r.ok) onClose()
    else setFailed(r.error)
  }

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose()
      }}
      title={m.title}
      description={m.description}
      hideDescription
      footer={
        <>
          <DialogClose>
            <Button>{m.cancel}</Button>
          </DialogClose>
          <Button
            variant="primary"
            icon={<Icon name="save" />}
            disabled={trimmed === '' || busy}
            onClick={() => void save()}
          >
            {same === undefined ? m.save : m.replace}
          </Button>
        </>
      }
    >
      {failed !== undefined ? <ErrorMessage error={failed} /> : null}
      <Field
        label={m.name}
        info={w.saveTips.name}
        messages={
          same === undefined ? [] : [{ id: 'replaces', severity: 'note', text: m.replaces }]
        }
      >
        <FieldInput
          face="text"
          value={name}
          maxLength={60}
          onChange={(e) => setName(e.target.value)}
        />
      </Field>
      <Field label={m.exactTool} kind="toggle" info={w.saveTips.exactTool}>
        <Checkbox
          label={m.exactTool}
          hideLabel
          checked={exactTool}
          onCheckedChange={(v) => setExactTool(v === true)}
        />
      </Field>
      {material !== undefined ? (
        <Field label={m.material} kind="toggle" info={w.saveTips.material}>
          <Checkbox
            label={m.material}
            hideLabel
            checked={materialName}
            onCheckedChange={(v) => setMaterialName(v === true)}
          />
        </Field>
      ) : null}
      {plan.machine !== undefined ? (
        <Field label={m.machine} kind="toggle" info={w.saveTips.machine}>
          <Checkbox
            label={m.machine}
            hideLabel
            checked={machine}
            onCheckedChange={(v) => setMachine(v === true)}
          />
        </Field>
      ) : null}
    </Dialog>
  )
}
