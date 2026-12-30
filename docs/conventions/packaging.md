# Packaging and local install

Status: implemented

How the app is packaged (macOS: `DFYOM.app`; Linux: an unpacked folder, [below](#linux)) and installed for the developer. Local installs only: no code signing, no notarization, no installer image, AppImage/deb or auto-update yet; Windows is not packaged. Config: [`electron-builder.config.mjs`](../../electron-builder.config.mjs).

## Commands

| Command                  | Does                                                                                                                                                                                                                                                |
| ------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `npm run package`        | `electron-vite build`, the [third-party notices](#third-party-notices), then electron-builder `--dir` for this platform: `release/mac-arm64/DFYOM.app`, Linux `release/linux-unpacked/` (`linux-arm64-unpacked` on arm64); `release/` is gitignored |
| `npm run notices`        | Only the [third-party notices](#third-party-notices), from the current `out/` (run after `npm run build`)                                                                                                                                           |
| `npm run install:local`  | `package`, then [`scripts/install-local.mjs`](../../scripts/install-local.mjs) copies the app to `~/Applications/DFYOM.app`, Linux `~/.local/opt/dfyom` with a [desktop entry](#linux) (no sudo)                                                    |
| `npm run smoke:packaged` | The [smoke tests](testing.md#app-playwright-for-electron) on the packaged executable in `release/` ([`scripts/smoke-packaged.mjs`](../../scripts/smoke-packaged.mjs)), windows hidden; run after `package`                                          |

`smoke:packaged` is optional, not part of `npm run check` or CI. **When a milestone is reached** (a plan in [plans/](../plans/) closes), run `npm run install:local`, then `npm run smoke:packaged`, so the installed app is that milestone's version ([versioning.md](versioning.md); `install:local` prints what the installed copy reports). The paths per platform live in [`scripts/packaged-app.mjs`](../../scripts/packaged-app.mjs). Package from a real `node_modules`: with a **symlinked** `node_modules` (a worktree sharing the main checkout's) electron-builder cannot resolve the transitive dependencies ("cannot find path for dependency") and ships an app without them (pino's `sonic-boom`, serialport's parsers and binding) that does not start; an APFS clone (`cp -c -R`) works. `install:local` refuses such a package.

## Install

- The installed copy is replaced only while it is not running: a process whose own binary lies in the installed folder ([`scripts/running-app.mjs`](../../scripts/running-app.mjs): `/proc/<pid>/exe`, macOS `ps`; not its command line, which an editor or an agent may fill with that path) → the script refuses with a message and exits 1; quit DFYOM and run it again. Its CLI and MCP servers count too: they run the same binary.
- It copies (macOS `ditto`, Linux `cp -a`) to a hidden `.<name>.installing` next to the target, then swaps it in, so a failed copy keeps the old app.
- On Linux it also writes the desktop entry, icon and MIME type ([Linux](#linux)).
- App data (projects, library, settings, logs) lives in the user's app data folder ([persistence.md](../architecture/persistence.md#files-and-folders)), not in the bundle, so it survives reinstalling.

## Configuration

- **`appId` `app.dfyom`** (reverse DNS of the product name; no domain is registered, and it only has to be unique on the machine). It is the macOS bundle identifier; changing it later makes macOS treat the app as a different one (permissions, Dock).
- **`productName` `DFYOM`:** the bundle and menu name; the dev-only bundle rename ([ui.md](ui.md#app-name-and-icon)) is not needed.
- **Target** `dir`: macOS `arm64` (the developer's Mac), Linux this machine's architecture (`x64` or `arm64`). A `dmg`, `zip`, AppImage or deb target is one more entry in `mac.target` / `linux.target` when wanted.
- **asar:** on. The main process reads `manifold.wasm`, the vendored `cavalier_contours.wasm` and `occt-import-js.wasm` (STEP import, [ADR 0022](../decisions/0022-occt-import-js-for-step-import.md)) with `fs` from inside the asar; only the native serial binding is unpacked ([native modules](#native-modules)).
- **Signing:** `identity: null`, `notarize: false`. The binaries keep Electron's ad hoc linker signature, enough for Apple Silicon; the bundle is not sealed, so Gatekeeper would refuse a copy downloaded from the internet (quarantined), not a local build.
- **Icon:** `build/icon.icns` (with `icon.ico`, `icon.png`) in `buildResources`, generated by `npm run icon` and committed ([ui.md § App name and icon](ui.md#app-name-and-icon), B21, approved in L3, D33); electron-builder copies it to `DFYOM.app/Contents/Resources/icon.icns` and sets `CFBundleIconFile`.
- **Fuses** are left at Electron's defaults (`runAsNode` on, which the [`dfyom` launcher](#launcher) needs, [llm-api.md](../architecture/llm-api.md#processes-and-hosting)).
- **File association** and the **launcher**: below.

## App identity

What the app is called comes from `package.json` alone (alpha EX6): `productName` is the name people see, `name` the one in files and commands. `src/shared/identity.ts` gives them to the app, the CLI and the agent connection, `scripts/app-identity.mjs` to packaging and install.

| From          | Now         | Used for                                                                                                                                                                                              |
| ------------- | ----------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `productName` | `DFYOM`     | bundle, Dock, menus, window titles, `StartupWMClass`, and the data folder of the app and the CLI ([persistence.md](../architecture/persistence.md#files-and-folders))                                 |
| `name`        | `dfyom`     | Linux binary and install folder, [launcher](#launcher), the names of the desktop entry, icon and MIME file, the server name in the [agent connection](ui.md#connect-an-agent-hardening-a4) and in MCP |
| `app.<name>`  | `app.dfyom` | macOS bundle identifier                                                                                                                                                                               |

- Another copy of the app with other values shares no folder, menu entry or agent name with this one ([below](#a-second-copy-of-the-app)).
- **Not identity** but format, the same in every copy: the `.dfyom` file type (`application/x-dfyom`, "DFYOM Project"), the `dfyom://` addresses and the `dfyom` object of scripts, the header of written gCode, `DFYOM_*` environment variables.
- `src/renderer/index.html` has the name as its first title; sentences in help and messages say DFYOM as a word. Neither follows by itself, but the texts that tell which app is meant do: titles, the Help menu, quitting, unsaved changes, connecting an agent.
- Tests pin every present name and path: `src/main/identity.test.ts`, `scripts/app-identity.test.mjs`. Changing one leaves the user's data behind in the old folder.

## A second copy of the app

A build whose `package.json` has other names and an `appCopy` entry installs beside the main app. The main app has no such entry.

| `appCopy`             | Meaning                                                                                                                                                                                          |
| --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `ownsFileType: false` | `.dfyom` stays with the main app: no MIME file, no `MimeType` in the desktop entry, no document type in the bundle. The copy opens projects from its own menu, by drop and from its command line |
| `dataFrom: "DFYOM"`   | At its first install the copy's data folder starts as a copy of that app's                                                                                                                       |

**The data copy** ([`scripts/copy-app-data.mjs`](../../scripts/copy-app-data.mjs), run by `install:local` before the app is put in place; alone: `node scripts/copy-app-data.mjs <from> <to>`):

- The source is only read. An existing target is left as it is, whatever it holds. The copy is made beside the target and renamed at the end, so it is there completely or not at all.
- **While the main app runs** it is safe: that app replaces its files whole, and when one changed during the copy, the copy is made again; after five tries it is refused.
- **Copied:** settings, remembered state (windows, folders, recent files), the library with its machines, the record of the last run if it finished, [what cut last in each plan's piece](../modes/run-operations.md#what-else-ran-df1692), the surface of each machine's Z zero ([taken only while G54 Z agrees](../modes/z-reference.md#the-zero-level-over-connections-df1558)), and each project's save history. A path in them that leads into the source folder is moved to the copy; links are copied as the files they lead to.
- **Not copied:** unsaved work and locks (the main app offers that work, once); a run that did not finish (only one app may go on with it); the tool in the spindle (an old record would skip a tool change; without one the first run waits); running instances and their tokens, logs, Chromium's own files.
- **Refused** while the source still has settings to write back to a controller: connect that machine there first. When the copy is refused, nothing is installed.
- A new file in the data folder needs its rule in `DATA_FILES`; a test finds a missing one.

After that the two share nothing. Both open the same project files: a save over a version the other wrote asks first ([changed on disk](../architecture/persistence.md#changed-on-disk-ex4)). A serial port is held by one of them at a time. Each keeps its own record of the tool in the spindle and reads the other's: after one has connected to a machine, the other's next run [waits at its first tool](../modes/run.md#two-copies-of-the-app-df1536). For that `APP_COPIES` in `src/shared/identity.ts` names every copy; a new one is added there first, and the installed copies updated. A version from before DF1536 does not tell: while one of the two is that old, the other asks at every connection.

## Linux

Packaged with the `linux` section of the config: target `dir`, `executableName` `dfyom`, so the folder holds `dfyom` (the Electron binary), `resources/app.asar`, the licence texts and `resources/bin/dfyom` ([launcher](#launcher)). A `dir` target makes no desktop integration, so `install:local` writes it under `$XDG_DATA_HOME` (`~/.local/share`), replacing earlier copies:

- `applications/dfyom.desktop`: `Exec="~/.local/opt/dfyom/dfyom" %F` (absolute), `Icon=dfyom`, `MimeType=application/x-dfyom`, `StartupWMClass=DFYOM` (Electron's window class is the product name).
- `icons/hicolor/512x512/apps/dfyom.png`: `build/icon-512.png`. It has to be in a theme's `apps` folder: Omarchy's launcher and dock index only those, so an unthemed `icons/dfyom.png` (installs before 2026-12-27) is not found there.
- `mime/packages/dfyom.xml` (not for a [second copy](#a-second-copy-of-the-app)): `application/x-dfyom` for `*.dfyom` (a project file is a zip, so without it a file manager offers an archive tool), then `update-mime-database` and `update-desktop-database` when installed.

The app opens a `.dfyom` given on its command line ([ui.md § Project files](ui.md#project-files)), so the desktop's "Open With" works. Chromium's sandbox needs unprivileged user namespaces (on by default on Arch and Fedora; Ubuntu 24.04 restricts them, see [testing.md](testing.md#ci-e2e-job)); `chrome-sandbox` is not made setuid, which would need root. The CLI launcher is not put on the `PATH`: `ln -s ~/.local/opt/dfyom/resources/bin/dfyom ~/.local/bin/dfyom` does it.

## File association

`fileAssociations` declares the project file (hardening U5): extension `dfyom`, name "DFYOM Project", role `Editor`, rank `Owner`; electron-builder writes it as `CFBundleDocumentTypes` into `Info.plist`, so Finder opens `.dfyom` files with DFYOM (double-click, "Open With", a file dropped on the Dock icon). On Linux the desktop entry and MIME type that `install:local` writes do it ([Linux](#linux)). The documents use the app icon (no document icon of their own yet). macOS registers the association when the app is copied to `~/Applications` (Launch Services; `lsregister -f` on the app forces it). How the app opens such a file (macOS `open-file`, launch arguments, one instance per data folder): [ui.md § Project files](ui.md#project-files). The development build declares nothing (it is not a bundle of its own).

## Launcher

`DFYOM.app/Contents/Resources/bin/dfyom` (Linux `<folder>/resources/bin/dfyom`; hardening A4): a POSIX `sh` script ([`build/bin/dfyom`](../../build/bin/dfyom), copied by `extraResources`, mode `0755`) that runs the headless CLI / MCP entry with the app's own binary: `ELECTRON_RUN_AS_NODE=1 exec Contents/MacOS/DFYOM Contents/Resources/app.asar/out/main/cli.js "$@"` (Linux: `<folder>/dfyom` on `<folder>/resources/app.asar/…`; the script takes the binary in `MacOS/` when there is one, else the one with its own name) ([llm-api.md § Processes](../architecture/llm-api.md#processes-and-hosting)). It finds the bundle from its own path, following symlinks, so `ln -s ~/Applications/DFYOM.app/Contents/Resources/bin/dfyom ~/.local/bin/dfyom` works. Under `ELECTRON_RUN_AS_NODE` the binary is plain Node with asar support: no Dock icon, no window, no single-instance lock; the workers and the machine host run as `worker_threads` from the same asar. Help → Connect an agent… shows the `claude mcp add` lines with this path ([ui.md](ui.md#connect-an-agent-hardening-a4)). The launcher is not signed separately; it is a text file inside the bundle.

## What goes in

- `out/**` (main, preload, renderer, worker and machine-host chunks, `cavalier_contours.wasm` via `?asset`) and `package.json`; no source maps, fixtures or vendor sources.
- **Production dependencies:** only the packages the main process `require`s at run time (`MAIN_EXTERNALS` in the config) and their dependencies. Renderer libraries are bundled by Vite and left out; `manifold-3d` ships only `manifold.js` and `manifold.wasm` (its own dependencies serve its CLI); `occt-import-js` only its `dist/` (glue, wasm, the wrapper's and OCCT's licence texts) and `LICENSE.md`, without its examples, sources and test models ([ADR 0022](../decisions/0022-occt-import-js-for-step-import.md)). A new `require` of a dependency in `src/main` must be added to `MAIN_EXTERNALS`.
- **Licence texts** in `DFYOM.app/Contents/Resources`: `LICENSE.txt` (the app, GPL-3.0-or-later) and the generated `THIRD_PARTY_NOTICES.txt` ([below](#third-party-notices)); Electron adds its own `LICENSE.electron.txt` and `LICENSES.chromium.html`.

## Native modules

`serialport` (MIT, with `@serialport/bindings-cpp`; hardening M1, [run-machine.md](../modes/run-machine.md#serial-transport)) is the only native dependency. Its licences are all MIT, so it is GPL-3.0-or-later compatible ([ADR 0014](../decisions/0014-gpl-3-or-later-license.md)); the [notices](#third-party-notices) list it with the other main-process packages.

- **Prebuilt, no rebuild:** `@serialport/bindings-cpp` ships N-API prebuilds (`prebuilds/<platform>-<arch>/…node`, loaded by `node-gyp-build`). N-API is ABI-stable across Node and Electron, so the same binary loads in Node (tests, CLI), in Electron's utility process and in a `worker_threads` worker; `npmRebuild` stays `false` and no compiler is needed.
- **Unpacked from the asar:** a `.node` file cannot be loaded from inside an asar, so the config sets `asarUnpack` for `@serialport/bindings-cpp`'s `prebuilds` and `node-gyp-build` finds the binary in `app.asar.unpacked` (Electron redirects the path).
- **Loaded only in the machine host** and only when a serial port is listed or opened (lazy `import('serialport')`), so a broken binary never stops the app or a virtual connection; it fails the serial connect with `machine.connection`.
- The package's `darwin-x64+arm64` and `linux-x64`/`linux-arm64` prebuilds are used; the others are not removed (a few hundred KB).

## Third-party notices

[`scripts/third-party-notices.mjs`](../../scripts/third-party-notices.mjs) writes `out/THIRD_PARTY_NOTICES.txt` after `electron-vite build`; electron-builder copies it to `Contents/Resources` (kept out of the asar). **Help → Open-source licences** (and the button in [About DFYOM](ui.md#about-dfyom-df960)) opens it in a read-only window ([`src/main/licences-window.ts`](../../src/main/licences-window.ts): plain text, no preload or project session, never shown in hidden runs; menu items it receives go to a project window). In development it shows `out/THIRD_PARTY_NOTICES.txt` once `npm run notices` ran, else a hint.

What it covers, each with its licence, where it is used, its source and its licence and NOTICE files:

- **Bundled packages:** every `node_modules` package Rolldown put into `out/**/*.js` (today the renderer's: React, Radix, three.js, drei, …; the icons are DFYOM's own, [ui.md § Icons](ui.md#icons)), read from the `// <module path>` comment above each module. A file without these comments (a minified build) fails the script, so the list cannot silently empty.
- **Main-process runtime packages:** `MAIN_EXTERNALS` and their dependencies, the same closure electron-builder ships ([What goes in](#what-goes-in); `runtimeClosureDirs` in the config).
- **Vendored assets** (`VENDORED` in the script): `cavalier_contours.wasm` with its crate notices (`vendor/cavalier-contours/THIRD-PARTY-NOTICES.txt`). Every directory under `vendor/` and every font file under `src/` or `vendor/` must be listed; a test ([`third-party-notices.test.mjs`](../../scripts/third-party-notices.test.mjs)) checks it. No font files are shipped: the UI uses system font stacks.
- **Data with its own terms** (`DATA` in the script): the Hershey single-line fonts (`src/core/text/hershey/fonts.json`), listed with the acknowledgement the file carries ([text.md](../modes/text.md#fonts-and-licences)).
- **Libraries compiled into a package's binary** (`EMBEDDED`): Clipper2 (BSL-1.0) and the Emscripten runtime (MIT) in `manifold.wasm`; Open CASCADE Technology (LGPL-2.1 with the OCCT exception, its text read from the package's `dist/license.occt.txt`) and the Emscripten runtime in `occt-import-js.wasm`; the Emscripten runtime in the QuickJS variant's `emscripten-module.wasm` (code mode's sandbox, [ADR 0023](../decisions/0023-code-execution-agent-surface.md); QuickJS's MIT text is in the package's `LICENSE`).
- **Packages without a licence file in their npm tarball** (`MISSING_LICENCE_FILES`): the copyright line of their repository's LICENSE, used only while `package.json` names the same licence (today `@react-three/fiber`, `react-remove-scroll-bar`).

The script **fails** when a package has no licence text or a licence expression that cannot be met with GPL-3.0-or-later compatible licences (`ALLOWED`: permissive licences, MPL-2.0, LGPL, GPL-2.0-or-later and GPL-3.0; not GPL-2.0-only, SSPL, proprietary or `SEE LICENSE IN`), and prints a summary by licence. A bare deprecated SPDX id such as `LGPL-2.1` (occt-import-js's `package.json`) is read as the stricter `-only`. A dependency that fails needs a decision ([ADR 0014](../decisions/0014-gpl-3-or-later-license.md)), not an entry in `ALLOWED`.

## Smoke test

`DFYOM_E2E_APP=<executable>` makes the e2e fixture launch that executable instead of `out/main/index.js`. `DFYOM_HIDE_WINDOWS=1` is honoured by packaged builds too, so the packaged run shows no window. On a packaged app the first smoke test also checks `app.isPackaged`, the name `DFYOM`, the asar app path and the licence texts (`LICENSE.txt`, `THIRD_PARTY_NOTICES.txt`), and runs the [launcher](#launcher) (`bin/dfyom tools`, which must list `project.open`) and, on macOS, reads the `.dfyom` document type from `Info.plist`. Playwright starts Electron with `--no-sandbox` on Linux, so the smoke run does not cover the [sandbox](#linux). A smoke test opens Help → Open-source licences (on a packaged app it must show the generated notices).

A dependency missing from the asar makes the packaged app stop at start with Electron's main-process error box; in a hidden run the boot step ([testing.md](testing.md#end-to-end)) prints the error and exits with code 70 instead. ESM-only packages that main imports (the help parser's `mdast-util-from-markdown`, `mdast-util-gfm-table`, `micromark-extension-gfm-table`) are bundled into main (`externalizeDeps.exclude` in `electron.vite.config.ts`), not added to `MAIN_EXTERNALS`. To find it, require the externals inside the app with `ELECTRON_RUN_AS_NODE=1 DFYOM.app/Contents/MacOS/DFYOM -e "require('module').createRequire('<app.asar>/out/main/index.js')('<pkg>')"`.

## Dependency

`electron-builder` (dev dependency, MIT, so GPL-3.0-or-later compatible per [ADR 0014](../decisions/0014-gpl-3-or-later-license.md)); it is a build tool and is not shipped in the app.
