// The machine editor's Laser tab: a laser module beside the spindle and its presets (DF234 LZ2).
// Docs: docs/architecture/library.md#laser-head, docs/conventions/ui-library-window.md#laser-tab
import type { LaserWiring } from '../../../core/library/laser.dto'
import type { HelpTip } from '../ui/info/help-tip'

const at = (anchor: string): NonNullable<HelpTip['more']> => ({ article: 'laser-head', anchor })

export const laserMessages = {
  tab: 'Laser',
  title: 'Laser head',
  none: 'No laser head',
  noneHint: 'A laser module mounted beside the spindle. The spindle stays the main head.',
  about: (label: string) => `About ${label}`,
  addModule: (module: string) => `Add ${module}`,
  addOther: 'Add another laser',
  otherName: 'Laser',
  remove: 'Remove laser',
  name: 'Name',
  power: 'Optical power',
  wavelength: 'Wavelength (nm)',
  spotSize: 'Spot size',
  pointer: 'Pointer beam',
  position: 'Position',
  offsetX: 'Offset X',
  offsetY: 'Offset Y',
  focusBelowNose: 'Focus below nose',
  focusDistance: 'Focus distance',
  notMeasured: 'Not measured',
  output: 'Output',
  wiring: 'Laser signal',
  wirings: { sharedPwm: 'Shared with spindle', ownOutput: 'Own signal' } satisfies Record<
    LaserWiring,
    string
  >,
  separateSignalConfirmed: 'Own signal measured',
  maxS: 'Max S',
  minS: 'Min S',
  airAssist: 'Air assist',
  airOutputs: { none: 'None', M8: 'M8 (flood)', M7: 'M7 (mist)' },
  /** Issues of a draft the form itself finds. */
  required: { power: 'Enter the optical power.', wavelength: 'Enter the wavelength.' },
  offsetBoth: 'Set both X and Y of the offset, or neither.',
  presets: {
    title: 'Presets',
    caption: 'Laser presets',
    empty: 'No presets',
    emptyHint: 'Power, speed and passes that worked on a material. Test on scrap first.',
    add: 'Add preset',
    remove: (name: string) => `Remove ${name}`,
    defaultName: (n: number) => `Preset ${n}`,
    field: (preset: string, column: string) => `${column} of ${preset}`,
    anyMaterial: 'Any material',
    columns: {
      name: 'Name',
      materialClass: 'Material',
      finish: 'Finish',
      power: 'Power',
      speed: 'Speed',
      passes: 'Passes',
      lineInterval: 'Line interval',
      angle: 'Angle',
      zStepPerPass: 'Z step per pass',
      airAssist: 'Air assist',
    },
    /** Compact labels above the cells. */
    short: {
      name: 'Name',
      materialClass: 'Material',
      finish: 'Finish',
      power: 'Power',
      speed: 'Speed',
      passes: 'Passes',
      lineInterval: 'Interval',
      angle: 'Angle',
      zStepPerPass: 'Z step',
    },
    tips: {
      materialClass: {
        what: 'The material the preset is for; Any fits every stock.',
        more: at('presets'),
      },
      finish: {
        what: 'The surface in your words: the same metal marks differently raw, anodised or painted.',
        typical: 'anodised · marking spray',
        unset: 'any finish',
        more: at('presets'),
      },
      power: {
        what: 'Share of the full optical power, sent as S between Min S and Max S.',
        typical: '20–100 %',
        more: at('presets'),
      },
      speed: {
        what: 'Feed of the marking moves. Slower puts more heat into each millimetre.',
        typical: '500–3000 mm/min',
        more: at('presets'),
      },
      passes: {
        what: 'How often each line is burned.',
        why: 'More passes mark darker.',
        typical: '1–3',
        more: at('presets'),
      },
      lineInterval: {
        what: 'Distance between the lines of a filled area, about the spot size for a solid fill.',
        typical: '0.03–0.1 mm',
        unset: 'the spot size',
        more: at('presets'),
      },
      angle: {
        what: 'Direction of a fill’s lines, counter-clockwise from X.',
        unset: '0°',
        more: at('presets'),
      },
      zStepPerPass: {
        what: 'How far the focus moves down before each further pass.',
        typical: '0 mm for marking',
        unset: '0',
        more: at('presets'),
      },
      airAssist: {
        what: 'Runs the laser’s air assist output during this preset.',
        more: at('output'),
      },
    } satisfies Record<string, HelpTip>,
  },
  tips: {
    group: {
      what: 'The laser module on the Z carriage, beside the spindle.',
      why: 'DFYOM stores it here; laser passes come later.',
      more: at('in-dfyom'),
    },
    power: {
      what: 'Light that leaves the module, not the electrical input.',
      typical: '2 W (infrared) · 5–20 W (blue diode)',
      more: at('the-module'),
    },
    wavelength: {
      what: 'Decides which safety glasses protect you. Over 700 nm the beam is invisible.',
      typical: '1064 (infrared) · 455 (blue)',
      more: at('safety'),
    },
    spotSize: {
      what: 'Width of the beam in focus, so the thinnest line it draws.',
      typical: '0.03–0.1 mm',
      unset: 'unknown',
      more: at('the-module'),
    },
    pointer: {
      what: 'The module shows a weak visible beam, so you see where it would mark.',
      more: at('the-module'),
    },
    offsetX: {
      what: 'Beam axis minus spindle axis along machine X. 0 is a measured value too.',
      why: 'Laser moves shift by it.',
      unset: 'never measured',
      more: at('position'),
    },
    offsetY: {
      what: 'Beam axis minus spindle axis along machine Y. 0 is a measured value too.',
      why: 'Laser moves shift by it.',
      unset: 'never measured',
      more: at('position'),
    },
    focusBelowNose: {
      what: 'How far the focal point lies below the [[spindle-nose]]; negative is above it.',
      why: 'Sets Z for laser moves.',
      unset: 'never measured',
      more: at('position'),
    },
    focusDistance: {
      what: 'From the module’s lower face to the focal point, as its maker states it or as you measure it.',
      unset: 'unknown',
      more: at('position'),
    },
    wiring: {
      what: 'Own signal: the laser socket has a [[pwm|PWM]] signal of its own, not just its own connector. Many boards send the spindle’s signal to both.',
      more: at('check-the-laser-signal'),
    },
    separateSignalConfirmed: {
      what: 'Laser unplugged, spindle running: the laser socket’s PWM pin reads about 0 V.',
      why: 'Until you measured it, treat the signal as shared.',
      more: at('check-the-laser-signal'),
    },
    maxS: {
      what: 'S that means full power in laser mode.',
      typical: '1000',
      grbl: 30,
      more: at('output'),
    },
    minS: {
      what: 'Lowest S in laser mode; the output never goes below it while on.',
      typical: '0',
      grbl: 31,
      more: at('output'),
    },
    airAssist: {
      what: 'Controller output that runs the air pump. Air keeps smoke off the lens.',
      unset: 'no air assist',
      more: at('output'),
    },
  } satisfies Record<string, HelpTip>,
}
