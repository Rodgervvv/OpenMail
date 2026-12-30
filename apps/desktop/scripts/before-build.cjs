/**
 * electron-builder `beforeBuild` hook (runs once per platform + arch).
 *
 * Windows is cross-built from macOS:
 * - better-sqlite3 is fine — electron-rebuild picks its win32 prebuild through
 *   the module's own prebuild-install, with the right --platform/--arch.
 * - The macOS Contacts add-on is not: it is Objective-C++ with no prebuilds,
 *   and electron-rebuild's node-gyp strategy refuses to cross-compile
 *   (`platform !== process.platform` throws). It is macOS-only anyway, and
 *   `win.files` keeps it out of the Windows bundle.
 *
 * For win32 this hook therefore:
 * - removes the Contacts symlink from `node_modules` so the rebuild walker
 *   never reaches it, saving its target in a marker file (restored after the
 *   build by scripts/build-all.mjs);
 * - renames the add-on's real directory (`native/mac-contacts-native` →
 *   `native/.mac-contacts-native.bak`) so electron-builder's dependency
 *   collector cannot resolve it and copies nothing into the Windows asar.
 *   `win.files` alone cannot do this: the `file:` dependency is copied from its
 *   real path (the directory itself is the matcher's source), so root-relative
 *   excludes never match its contents;
 * - deletes `.forge-meta` in better-sqlite3 so electron-rebuild cannot skip
 *   the rebuild. That marker records `<arch>--<abi>` only — after a darwin
 *   x64 build it would match win32 x64 and the wrong binary would ship.
 *
 * Returning `true` is essential: resolving to `false` makes electron-builder
 * treat node_modules as "handled externally" and skip copying them into the
 * app entirely (the Windows bundle once shipped without any dependencies).
 */

const {
  existsSync,
  readFileSync,
  readlinkSync,
  renameSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync
} = require('node:fs')
const { join } = require('node:path')

const ROOT = join(__dirname, '..')
const CONTACTS_LINK = join(ROOT, 'node_modules/@openmail/mac-contacts-native')
const CONTACTS_DIR = join(ROOT, 'native/mac-contacts-native')
// Park the add-on under `node_modules`, outside the app's source tree: the
// dependency collector and the `files` walker never scan there. Renaming it
// inside `native/` would still be copied, because that directory is in scope.
const CONTACTS_DIR_HIDDEN = join(ROOT, 'node_modules/.openmail-contacts-src')
// The original symlink is relative to node_modules/@openmail/, so it cannot be
// moved; only its target text is saved. The marker is a plain file under
// node_modules, which electron-builder's file copy never picks up.
const CONTACTS_MARKER = join(ROOT, 'node_modules/.openmail-contacts-link')
const SQLITE_FORGE_META = join(ROOT, 'node_modules/better-sqlite3/build/Release/.forge-meta')

function hideContactsAddon() {
  // npm installs the Contacts add-on only on macOS (`os: ["darwin"]` +
  // optionalDependencies), so on Windows there is normally no symlink in
  // node_modules. In that case the source directory is already invisible to
  // the dependency collector (win.files excludes `native/`) and must be left
  // in place: renaming it makes `npm list` report an invalid tree and the
  // collector fails with ENOENT.
  if (!existsSync(CONTACTS_LINK) && !existsSync(CONTACTS_MARKER)) return
  // Rename the add-on source directory too: the dependency collector resolves
  // `file:` deps to their real path and copies that directory byte-for-byte,
  // bypassing `files` patterns. On Windows the add-on never loads, so the
  // directory is put aside for the duration of the build.
  if (!existsSync(CONTACTS_DIR_HIDDEN) && existsSync(CONTACTS_DIR)) {
    renameSync(CONTACTS_DIR, CONTACTS_DIR_HIDDEN)
    console.log('[before-build] Contacts add-on source moved aside (win32)')
  }
  if (existsSync(CONTACTS_MARKER)) return // symlink already hidden (or left over)
  const target = readlinkSync(CONTACTS_LINK)
  writeFileSync(CONTACTS_MARKER, target)
  unlinkSync(CONTACTS_LINK)
  console.log('[before-build] Contacts add-on hidden from the dependency tree (win32)')
}

function restoreContactsAddon() {
  if (existsSync(CONTACTS_DIR_HIDDEN) && !existsSync(CONTACTS_DIR)) {
    renameSync(CONTACTS_DIR_HIDDEN, CONTACTS_DIR)
    console.log('[before-build] Contacts add-on source restored')
  }
  if (!existsSync(CONTACTS_MARKER)) return
  const target = readFileSync(CONTACTS_MARKER, 'utf8').trim()
  if (!existsSync(CONTACTS_LINK)) symlinkSync(target, CONTACTS_LINK, 'dir')
  unlinkSync(CONTACTS_MARKER)
  console.log('[before-build] Contacts add-on symlink restored')
}

function forgetSqliteBuildMarker() {
  // `native/node_modules` is a node-gyp side effect (two Makefile fragments,
  // no package.json). It makes `npm list` report invalid and would otherwise
  // be copied into the bundle as a stray dependency.
  const nativeNodeModules = join(ROOT, 'native/node_modules')
  if (existsSync(nativeNodeModules)) {
    rmSync(nativeNodeModules, { recursive: true, force: true })
    console.log('[before-build] removed stale native/node_modules')
  }
  if (existsSync(SQLITE_FORGE_META)) unlinkSync(SQLITE_FORGE_META)
  // `test_extension.node` is a better-sqlite3 test artifact from earlier
  // node-gyp runs; the app never loads it, and a stale copy from a foreign
  // arch would otherwise ship inside the bundle.
  const testExtension = join(ROOT, 'node_modules/better-sqlite3/build/Release/test_extension.node')
  if (existsSync(testExtension)) unlinkSync(testExtension)
}

module.exports = async function beforeBuild(context) {
  const platform = context?.platform
  const platformName = platform && typeof platform === 'object' ? platform.nodeName : platform
  if (platformName === 'win32') hideContactsAddon()
  // Clear the marker for every platform: whatever arch built last, the next
  // packaging pass must not treat its binary as already built for this arch.
  forgetSqliteBuildMarker()
  return true
}

module.exports.restoreContactsAddon = restoreContactsAddon
