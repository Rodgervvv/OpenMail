import Foundation

/// Placeholder for the device-sync port. The Electron implementation lives in
/// apps/desktop/src/main/device-sync (OMSYNC1 envelope, per-device snapshots,
/// LWW merge, tombstones). The wire format is specified in
/// packages/contracts/sync/omsync1.md and pinned by sync/vectors.json; the
/// Swift port must decrypt every vector before it ships.
public enum SyncEnvelopeCompatibility {
    public static let magic = "OMSYNC1"
}
