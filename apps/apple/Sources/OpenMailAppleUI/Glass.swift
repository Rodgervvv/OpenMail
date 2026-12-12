import SwiftUI

/// Liquid Glass helpers. On macOS 26+ the system glass effects are used; on
/// older systems these fall back to the regular materials so the layout and
/// hit targets stay identical.
public enum Glass {
    public static var isAvailable: Bool {
        if #available(macOS 26.0, *) { return true }
        return false
    }
}

public extension View {
    /// A floating glass surface for cards, toolbars and sheet headers.
    @ViewBuilder
    func glassSurface(cornerRadius: CGFloat = 12) -> some View {
        if #available(macOS 26.0, *) {
            self.glassEffect(.regular, in: .rect(cornerRadius: cornerRadius))
        } else {
            self.background(.regularMaterial, in: RoundedRectangle(cornerRadius: cornerRadius, style: .continuous))
        }
    }

    /// A pill-shaped glass chip, used for badges and filter controls.
    @ViewBuilder
    func glassCapsule() -> some View {
        if #available(macOS 26.0, *) {
            self.glassEffect(.regular, in: .capsule)
        } else {
            self.background(.regularMaterial, in: Capsule())
        }
    }

    /// Primary action styling: Liquid Glass prominent button on macOS 26+,
    /// bordered-prominent elsewhere.
    @ViewBuilder
    func glassPrimaryAction() -> some View {
        if #available(macOS 26.0, *) {
            self.buttonStyle(.glassProminent)
        } else {
            self.buttonStyle(.borderedProminent)
        }
    }

    /// Secondary / toolbar action styling.
    @ViewBuilder
    func glassSecondaryAction() -> some View {
        if #available(macOS 26.0, *) {
            self.buttonStyle(.glass)
        } else {
            self.buttonStyle(.accessoryBar)
        }
    }
}
