/**
 * opentype.js as it loads: a bundler takes its ES module, which has named exports only; Node
 * (main, the CLI, tests) takes its CommonJS file, whose names are on the default export only.
 */
import * as loaded from 'opentype.js'

// Reflect.get: a plain `loaded.default` makes the bundler warn that its module has none
export const opentype: typeof loaded =
  (Reflect.get(loaded, 'default') as typeof loaded | undefined) ?? loaded
