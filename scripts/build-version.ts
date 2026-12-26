// The version a build shows: `0.7.0` for a release, else with the commit it was built from,
// `0.7.0+106296b5a`, and `.modified` when the checkout had uncommitted changes. Computed when
// electron-vite builds (electron.vite.config.ts) and read in the app as `APP_VERSION`
// (src/shared/app-version.ts). Doc: docs/conventions/versioning.md
import { execFileSync } from 'node:child_process'

/** What git says about the checkout. */
export interface Checkout {
  /** Short id of HEAD. */
  readonly commit: string
  /** Tags on HEAD. */
  readonly tags: readonly string[]
  /** Uncommitted changes, untracked files (not ignored ones) included. */
  readonly modified: boolean
}

export interface BuildVersionOptions {
  /** package.json's `version`. */
  readonly version: string
  /** Undefined without a git checkout (a source archive). */
  readonly checkout: Checkout | undefined
  /** `DFYOM_RELEASE=1`: a release without its tag. */
  readonly release?: boolean
  /** `npm run dev`: the sources change while the app runs, so no commit describes it. */
  readonly dev?: boolean
}

/**
 * The commit goes behind a `+`: semver's build metadata, which comparisons of versions ignore, in
 * characters a gCode comment keeps. A modified checkout is never a release: nobody could rebuild it.
 */
export function buildVersion(o: BuildVersionOptions): string {
  const { version, checkout } = o
  if (o.dev === true) return `${version}+${checkout?.commit ?? 'unknown'}.dev`
  if (checkout === undefined) return o.release === true ? version : `${version}+unknown`
  if (checkout.modified) return `${version}+${checkout.commit}.modified`
  if (o.release === true || checkout.tags.includes(`v${version}`)) return version
  return `${version}+${checkout.commit}`
}

/** The checkout whose top folder is `dir`; undefined when it is none or git is missing. */
export function readCheckout(dir: string): Checkout | undefined {
  const git = (...args: string[]) =>
    execFileSync('git', args, {
      cwd: dir,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim()
  try {
    // a source archive unpacked inside another repository must not show that one's commit
    if (git('rev-parse', '--show-prefix') !== '') return undefined
    return {
      commit: git('rev-parse', '--short=9', 'HEAD'),
      tags: git('tag', '--points-at', 'HEAD').split('\n').filter(Boolean),
      modified: git('status', '--porcelain') !== '',
    }
  } catch {
    return undefined
  }
}
