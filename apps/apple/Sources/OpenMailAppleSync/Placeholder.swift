import Foundation

/// Placeholder for the device-sync port. The Electron implementation lives in
/// apps/desktop/src/main/device-sync (OMSYNC1 envelope, per-device snapshots,
/// LWW merge, tombstones). The Swift port must stay byte-compatible with that
/// envelope so a Mac on the native build can keep syncing with a desktop
/// still on the Electron build.
public enum SyncEnvelopeCompatibility {
    public static let magic = "OMSYNC1"
}
