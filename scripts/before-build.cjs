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
  symlinkSync,
  unlinkSync,
  writeFileSync
} = require('node:fs')
const { join } = require('node:path')

const ROOT = join(__dirname, '..')
const CONTACTS_LINK = join(ROOT, 'node_modules/@openmail/mac-contacts-native')
// The original symlink is relative to node_modules/@openmail/, so it cannot be
// moved; only its target text is saved. The marker is a plain file under
// node_modules, which electron-builder's file copy never picks up.
const CONTACTS_MARKER = join(ROOT, 'node_modules/.openmail-contacts-link')
const SQLITE_FORGE_META = join(ROOT, 'node_modules/better-sqlite3/build/Release/.forge-meta')

function hideContactsAddon() {
  if (existsSync(CONTACTS_MARKER)) return // already hidden (or left over)
  if (!existsSync(CONTACTS_LINK)) return // not installed (e.g. npm ci on Windows)
  const target = readlinkSync(CONTACTS_LINK)
  writeFileSync(CONTACTS_MARKER, target)
  unlinkSync(CONTACTS_LINK)
  console.log('[before-build] Contacts add-on hidden from the dependency tree (win32)')
}

function restoreContactsAddon() {
  if (!existsSync(CONTACTS_MARKER)) return
  const target = readFileSync(CONTACTS_MARKER, 'utf8').trim()
  if (!existsSync(CONTACTS_LINK)) symlinkSync(target, CONTACTS_LINK, 'dir')
  unlinkSync(CONTACTS_MARKER)
  console.log('[before-build] Contacts add-on symlink restored')
}

function forgetSqliteBuildMarker() {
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
