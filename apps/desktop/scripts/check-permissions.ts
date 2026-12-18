export {
  askPermission,
  getPermissionSnapshot,
  initPermissionConsent,
  isPermissionDeniedError,
  openPermissionSettings,
  permissionDeniedError,
  resetPermissionGateForTests,
  respondToPermission,
  runAsBackground,
  runAsInteractive,
  setPermissionRuntimeForTests,
  withKeychainPermission,
  withLocalNetworkPermission,
  withLocalNetworkUrlPermission,
  withOneTimePermission,
  withPermission
} from '../src/main/permission-gate'
export {
  clearLocalNetworkLookupCache,
  hostNeedsLocalNetworkPermission,
  isLocalNetworkAddress,
  isLoopbackHost,
  isReservedLocalHostname
} from '../src/main/local-network'
export { classifyMailSyncFailure } from '../src/main/imap-errors'
