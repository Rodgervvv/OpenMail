import OpenMailApple
import SwiftUI

/// Shared design tokens. Values mirror the Electron build's shadcn tokens
/// (`--radius: 0.625rem`, `--muted`, `--border`) so the two apps feel like
/// the same product, while the *controls* stay fully native.
public enum Theme {
    /// 0.625rem in the Electron build. macOS 26 uses 10pt for small controls,
    /// so this lines up with both.
    public static let cornerRadius: CGFloat = 10
    public static let cornerRadiusSmall: CGFloat = 6
    public static let cornerRadiusLarge: CGFloat = 14

    public static let sidebarWidth: CGFloat = 210
    public static let listMinWidth: CGFloat = 280
    public static let listIdealWidth: CGFloat = 360
    public static let listMaxWidth: CGFloat = 520

    /// The muted foreground used for secondary text in the web build.
    public static let secondary = Color(nsColor: .secondaryLabelColor)
    public static let tertiary = Color(nsColor: .tertiaryLabelColor)
}

/// Applies the system appearance preference from the settings model.
public struct AppearanceModifier: ViewModifier {
    let theme: AppPreferences.Theme

    public func body(content: Content) -> some View {
        switch theme {
        case .system: content
        case .light: content.preferredColorScheme(.light)
        case .dark: content.preferredColorScheme(.dark)
        }
    }
}

public extension View {
    func appAppearance(_ theme: AppPreferences.Theme) -> some View {
        modifier(AppearanceModifier(theme: theme))
    }

    /// A rounded, subtly bordered content card, matching the web build's
    /// `--card` + `border` combo without imitating its CSS.
    func card(cornerRadius: CGFloat = Theme.cornerRadius) -> some View {
        self
            .padding(12)
            .background(.regularMaterial, in: RoundedRectangle(cornerRadius: cornerRadius, style: .continuous))
            .overlay {
                RoundedRectangle(cornerRadius: cornerRadius, style: .continuous)
                    .strokeBorder(.separator, lineWidth: 0.5)
            }
    }
}

/// A small count badge, like the web build's `CountBadge`.
public struct CountBadge: View {
    let count: Int
    let highlighted: Bool

    public init(count: Int, highlighted: Bool = false) {
        self.count = count
        self.highlighted = highlighted
    }

    public var body: some View {
        if count > 0 {
            Text("\(count)")
                .font(.system(size: 10, weight: .medium))
                .monospacedDigit()
                .foregroundStyle(highlighted ? Color.white : Theme.secondary)
                .padding(.horizontal, 5)
                .padding(.vertical, 1)
                .background(
                    highlighted ? Color.accentColor : Color.secondary.opacity(0.15),
                    in: Capsule()
                )
        }
    }
}
