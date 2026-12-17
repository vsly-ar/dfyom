// Where `npm run package` puts the app on this platform, and where install:local installs it.
// Read by scripts/install-local.mjs and scripts/smoke-packaged.mjs.
// Doc: docs/conventions/packaging.md#commands
import { homedir } from 'node:os'
import { join } from 'node:path'

const ROOT = join(import.meta.dirname, '..')

/**
 * The packaged app of `platform` (`dir` target, electron-builder.config.mjs): `source` is what
 * `npm run package` writes under `release/`, `target` where install:local puts it, `executable`
 * the binary inside either (relative), `resources` the folder with `app.asar` (relative).
 * Undefined for a platform that is not packaged yet (Windows).
 */
export function packagedApp(platform = process.platform, arch = process.arch, home = homedir()) {
  if (platform === 'darwin')
    return {
      source: join(ROOT, 'release', 'mac-arm64', 'DFYOM.app'),
      target: join(home, 'Applications', 'DFYOM.app'),
      executable: join('Contents', 'MacOS', 'DFYOM'),
      resources: join('Contents', 'Resources'),
    }
  if (platform === 'linux')
    return {
      source: join(ROOT, 'release', arch === 'arm64' ? 'linux-arm64-unpacked' : 'linux-unpacked'),
      target: join(home, '.local', 'opt', 'dfyom'),
      executable: 'dfyom',
      resources: 'resources',
    }
  return undefined
}
