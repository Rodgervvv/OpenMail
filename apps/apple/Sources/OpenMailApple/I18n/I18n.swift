/**
 Port of the cross-platform i18n layer.

 Keys, values and `{name}` placeholders come straight from the Electron build's
 dictionaries so the two apps say exactly the same things. Plural entries carry
 a `|other` variant; `t(_:count:)` picks one. Adding a key means adding it to
 both tables, same as the JS build.
 */
import Foundation

public enum UiLanguage: String, Codable, CaseIterable, Sendable {
    case system
    case en
    case zhCN = "zh-CN"

    /// The two interface languages the Settings popup offers, in its order.
    /// "Follow system" is still stored and resolved at launch, but it is not
    /// a choice: the popup shows whichever language it resolved to.
    public static let selectable: [UiLanguage] = [.en, .zhCN]

    public var title: String {
        switch self {
        case .system: "Follow system"
        case .en: "English"
        case .zhCN: "简体中文"
        }
    }
}

public enum ConcreteLanguage: String, Sendable {
    case en
    case zhCN = "zh-CN"
}

public enum I18n {
    /// Resolved at launch from the preference and the system locale.
    private static let languageLock = NSLock()
    private nonisolated(unsafe) static var _language: ConcreteLanguage = .en
    public static var language: ConcreteLanguage {
        languageLock.lock(); defer { languageLock.unlock() }
        return _language
    }

    public static func resolve(_ preference: UiLanguage, systemLocale: String? = nil) -> ConcreteLanguage {
        switch preference {
        case .en: return .en
        case .zhCN: return .zhCN
        case .system:
            let locale = systemLocale ?? Locale.preferredLanguages.first ?? "en"
            return locale.hasPrefix("zh") ? .zhCN : .en
        }
    }

    public static func setLanguage(_ preference: UiLanguage, systemLocale: String? = nil) {
        let resolved = resolve(preference, systemLocale: systemLocale)
        languageLock.lock(); _language = resolved; languageLock.unlock()
    }

    static func table(_ language: ConcreteLanguage) -> [String: String] {
        language == .zhCN ? zhCNStrings : enStrings
    }

    /// Look up a key. Missing keys fall back to English, then to the key itself
    /// so a gap is visible instead of silently blank.
    public static func raw(_ key: String, language: ConcreteLanguage? = nil) -> String {
        let lang = language ?? self.language
        if let value = table(lang)[key] { return value }
        if let fallback = enStrings[key] { return fallback }
        return key
    }

    public static func t(_ key: String, _ params: [String: String] = [:]) -> String {
        let template = raw(key)
        return interpolate(template, params)
    }

    public static func t(_ key: String, count: Int) -> String {
        let variant = count == 1 ? key : "\(key)|other"
        var params: [String: String] = ["count": String(count)]
        params["count"] = String(count)
        return interpolate(raw(variant), params)
    }

    static func interpolate(_ template: String, _ params: [String: String]) -> String {
        guard !params.isEmpty else { return template }
        var result = template
        for (name, value) in params {
            result = result.replacingOccurrences(of: "{\(name)}", with: value)
        }
        return result
    }
}

/// Shorthand used throughout the UI: `t("nav.newMessage")`.
public func t(_ key: String, _ params: [String: String] = [:]) -> String {
    I18n.t(key, params)
}

/// Plural-aware shorthand: `t("inbox.messageCount", count: model.messages.count)`.
public func t(_ key: String, count: Int) -> String {
    I18n.t(key, count: count)
}
