// The GRBL 1.1 settings' help tips (DF229, HLQ5): one compact tip per `$N`, written once and used
// wherever a setting shows (the Library machine form, Run's Machine settings tab and controller
// table, the Import `$$` dialog). Each `more` opens the setting's `grbl-<N>` article in the Help
// window, which holds the plain explanation. Core's settings-catalog.ts keeps its technical
// one-liners for agents. Typical values: GRBL's defaults and two hobby references, a 3020-class
// router (screws, 300 × 200 mm) and a Shapeoko-class router (belts) — orientation, not values to
// copy. Checked by help.test.ts. Doc: docs/conventions/info-tips.md#help-tips-df229
import type { HelpTip } from '../ui/info/help-tip'

const tip = (n: number, t: Omit<HelpTip, 'grbl' | 'more'>): HelpTip => ({
  ...t,
  grbl: n,
  more: { article: `grbl-${n}` },
})

const axes = (first: number, t: (axis: 'X' | 'Y' | 'Z') => Omit<HelpTip, 'grbl' | 'more'>) =>
  Object.fromEntries((['X', 'Y', 'Z'] as const).map((a, i) => [first + i, tip(first + i, t(a))]))

/** One tip per GRBL 1.1 setting (`$0`–`$32`, `$100`–`$132`), by number. */
export const grblHelp: Readonly<Record<number, HelpTip>> = {
  0: tip(0, {
    what: 'Length of each step pulse sent to the stepper drivers.',
    why: 'Raise it only for drivers that miss short pulses.',
    typical: '10 µs (GRBL default); 3–20 µs',
  }),
  1: tip(1, {
    what: 'How long the motors stay powered after a move.',
    why: '255 keeps them on, so an axis cannot drift while idle.',
    typical: '25 ms (GRBL default) · 255 on most routers',
  }),
  2: tip(2, {
    what: 'Flips the step signal per axis, for drivers that expect it the other way.',
    typical: '0 (none flipped), rarely changed',
  }),
  3: tip(3, {
    what: 'Flips the direction of single axes (a bit mask: X 1, Y 2, Z 4).',
    why: 'The fix when an axis moves the wrong way.',
    typical: '0 · depends on the wiring',
  }),
  4: tip(4, {
    what: 'Flips the drivers’ enable signal, for drivers that are on when the pin is low.',
    typical: '0 (off)',
  }),
  5: tip(5, {
    what: 'Flips the [[limit switch]] inputs.',
    why: 'Normally-closed switches need it.',
    typical: '0 for normally-open · 1 for normally-closed switches',
  }),
  6: tip(6, {
    what: 'Flips the [[probe]] input, for probes and plates that open on contact.',
    typical: '0 for a touch plate',
  }),
  10: tip(10, {
    what: 'What the status report includes: machine or work position, buffer state.',
    why: 'DFYOM reads either; leave it as it is.',
    typical: '1 (GRBL default)',
  }),
  11: tip(11, {
    what: 'How much GRBL may round the corner between two moves to keep its speed.',
    why: 'Larger is faster with softer corners; run-time estimates use it.',
    typical: '0.005–0.02 mm',
    unset: '0.010 mm (GRBL default)',
  }),
  12: tip(12, {
    what: 'How far the short straight pieces GRBL cuts [[g2|arcs]] with may stray from the true arc.',
    typical: '0.002 mm (GRBL default), rarely changed',
  }),
  13: tip(13, {
    what: 'Reports positions in inches; settings stay in mm.',
    why: 'Not the program’s units: DFYOM writes G21 or G20 itself.',
    typical: '0 (mm)',
  }),
  20: tip(20, {
    what: 'GRBL refuses moves past the [[travel]] with an alarm; needs [[homing]] ($22).',
    why: 'DFYOM also refuses jogs and programs outside it.',
    typical: '1 on any machine with homing switches',
    unset: 'assumed on',
  }),
  21: tip(21, {
    what: 'A [[limit switch]] hit stops everything at once with an alarm.',
    typical: '1 with limit switches · 0 without',
  }),
  22: tip(22, {
    what: 'Enables [[homing]] to the limit switches, which sets machine zero.',
    why: 'Soft limits and machine coordinates need it.',
    typical: '1 with homing switches',
  }),
  23: tip(23, {
    what: 'Which way each axis homes (a bit mask): the [[homing corner]] X and Y drive to.',
    why: 'Must match the switches, or the 3D view is mirrored.',
    typical: '0 = back right (GRBL default) · 3 = front left',
  }),
  24: tip(24, {
    what: 'Speed of homing’s slow, accurate second touch of the switch.',
    typical: '25 mm/min (GRBL default); 25–100 mm/min',
  }),
  25: tip(25, {
    what: 'Speed of homing’s fast search for the switch.',
    typical: '500 mm/min (GRBL default); 500–2000 mm/min',
  }),
  26: tip(26, {
    what: 'A short wait for a bouncing switch to settle during homing.',
    typical: '250 ms (GRBL default); 25–250 ms',
  }),
  27: tip(27, {
    what: '[[Homing]] backs off this far to release the [[limit switch]]; machine zero ends there.',
    why: 'Too small: homing fails.',
    typical: '1–3 mm',
    unset: '1 mm (GRBL default)',
  }),
  30: tip(30, {
    what: 'The spindle speed GRBL maps to full [[pwm|PWM]] output; a higher S is clipped.',
    typical: '12,000 rpm (500 W DC) · 24,000 rpm (VFD) · 1000 rpm (GRBL default)',
  }),
  31: tip(31, {
    what: 'The spindle speed GRBL maps to the lowest [[pwm|PWM]] output.',
    typical: '0 rpm (GRBL default) · 6000–8000 rpm (VFD)',
  }),
  32: tip(32, {
    what: 'Laser mode: the spindle output drives a laser and moves never stop for S changes.',
    why: 'Off on a router: a spindle stops at every rapid. Runs are refused while on.',
    typical: '0 (off) on a router',
  }),
  ...axes(100, (a) => ({
    what: `Motor steps that move ${a} 1 mm, set by the motor, [[microstepping]] and the screw or belt.`,
    why: 'DFYOM keeps it to notice a reset controller.',
    typical: '320 steps/mm (5 mm screw, 8 microsteps) · 40 steps/mm (GT2 belt)',
  })),
  ...axes(110, (a) => ({
    what: `Max ${a} rate, also for [[g0|G0]] rapids.`,
    why: 'Plans flag a [[feed rate|feed]] above it; run-time estimates follow it.',
    typical:
      a === 'Z'
        ? '500–1000 mm/min (3020) · lower than X/Y'
        : '1500–3000 mm/min (3020) · 5000 mm/min (Shapeoko)',
  })),
  ...axes(120, (a) => ({
    what: `How quickly ${a} speeds up and slows down.`,
    why: 'Run-time estimates follow it the way GRBL plans its moves.',
    typical: '100–500 mm/s²; GRBL’s 10 mm/s² is a placeholder',
  })),
  ...axes(130, (a) => ({
    what: `How far ${a} can move from end to end.`,
    why: 'Plans check that stock and toolpaths fit inside it.',
    typical:
      a === 'X'
        ? '300 mm (3020) · ≈ 425 mm (Shapeoko 3)'
        : a === 'Y'
          ? '200 mm (3020) · ≈ 425 mm (Shapeoko 3)'
          : '50–75 mm',
  })),
}
