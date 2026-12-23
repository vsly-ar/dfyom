// Texts of Run's Console tab (hardening DF1205). Doc: docs/modes/run-console.md#ui

export const consoleMessages = {
  title: 'Console',
  about: 'About Console',
  tip: 'Sends one gCode or `$` line and shows the answer (MDI). Moves, zeros, the spindle and settings are named first: Enter again sends.',
  input: 'Line to send',
  log: 'Console log',
  showAll: 'Show all',
  showAllHint: 'Also the lines DFYOM sends itself',
  send: 'Send',
  cancel: 'Cancel',
  hold: 'Hold',
  resume: 'Resume',
  stop: 'Stop',
  changed: 'Changed since',
  waiting: 'Waiting for the machine',
  appLine: 'DFYOM',
  errorAbout: (code: number) => `About error ${code}`,
  refusedAbout: 'Why it was not sent',
  notSent: 'Not sent',
  left: 'Left behind',
  restore: 'Restore',
  restoreAbout: 'About Restore',
  restoreTip:
    'Puts back the modes DFYOM runs in, clears `G92` and the tool length, and turns the coolant off. Nothing moves. Modes also go back before the next move, zero or run.',
  /** Short words of why the field is off. */
  why: {
    toolChange: 'Not at a tool change.',
  },
  effects: {
    home: (axis?: string) => (axis === undefined ? 'Home all axes' : `Home ${axis}`),
    unlock: 'Unlock without homing',
    move: (axes: string, code: string, feed: string | undefined, spindleOff: boolean) =>
      [
        axes,
        code,
        ...(feed === undefined ? [] : [feed]),
        ...(spindleOff ? ['spindle off'] : []),
      ].join(' · '),
    zero: (system: string, axes: string) =>
      system === 'G54' ? `Work zero ${axes}` : `Work zero ${axes} · ${system}`,
    g92: (axes: string) => `G92 ${axes}`,
    toolLength: (axes: string) => `Tool length ${axes}`,
    same: 'unchanged',
    spindleOn: (turn: string, rpm: string) => `Spindle on ${rpm} rpm · ${turn}`,
    spindleOff: 'Spindle off',
    coolantOn: (code: string) => `Coolant on · ${code}`,
    coolantOff: 'Coolant off',
    setting: (n: number, from: string, to: string) => `$${n} ${from} → ${to}`,
  },
} as const
