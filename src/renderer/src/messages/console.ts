// Texts of Run's Console tab (hardening DF1205). Doc: docs/modes/run-console.md#ui
import { runTip } from './run'

export const consoleMessages = {
  title: 'Console',
  about: 'About Console',
  tip: runTip(
    'console',
    'Sends one gCode or `$` line and shows the answer (MDI). Moves, zeros, the spindle and settings are named first: Enter again sends.',
  ),
  input: 'Line to send',
  log: 'Console log',
  showAll: 'Show all',
  showAllHint: 'Also the lines DFYOM sends itself',
  send: 'Send',
  cancel: 'Cancel',
  changed: 'Changed since',
  waiting: 'Waiting for the machine',
  appLine: 'DFYOM',
  errorAbout: (code: number) => `About error ${code}`,
  refusedAbout: 'Why it was not sent',
  notSent: 'Not sent',
  /** Short words of why the field is off. */
  why: {
    toolChange: 'Not at a tool change.',
  },
  effects: {
    home: (axis?: string) => (axis === undefined ? 'Home all axes' : `Home ${axis}`),
    unlock: 'Unlock without homing',
  },
} as const
