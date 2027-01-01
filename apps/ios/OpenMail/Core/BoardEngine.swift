import Foundation

public enum BoardEngine {
    public static let builtInIds = ["important", "pending", "verification"]

    public static func defaults() -> [BoardDefinition] {
        [
            BoardDefinition(id: "important", title: "Important", icon: "Flame", description: "High-priority mail that needs attention.", enabled: true, position: 0, builtIn: true),
            BoardDefinition(id: "pending", title: "Needs reply", icon: "ListChecks", description: "Mail waiting for your reply.", enabled: true, position: 1, builtIn: true),
            BoardDefinition(id: "verification", title: "Verification codes", icon: "KeyRound", description: "One-time codes, kept out of Important.", enabled: true, position: 2, builtIn: true)
        ]
    }

    public static func evaluate(
        definition: BoardDefinition,
        messages: [MailMessage],
        actions: [String: String] = [:],
        nowMs: Int64 = Int64(Date().timeIntervalSince1970 * 1000)
    ) -> BoardView {
        guard definition.enabled else { return BoardView(definition: definition, items: [], total: 0, newCount: 0) }
        let candidates = messages.filter { message in
            guard message.archivedAt == nil, message.completedAt == nil else { return false }
            let action = actions[message.id]
            if action == "complete" || action == "suppress" { return false }
            if definition.builtIn {
                switch definition.id {
                case "important": return message.aiPriority == .high && !message.isVerification
                case "pending": return message.aiNeedsReply && !message.isVerification
                case "verification": return message.verificationCode != nil && (message.verificationExpiresAt == nil || (message.verificationExpiresAt ?? 0) > nowMs)
                default: return false
                }
            }
            return matches(rule: definition.rule, message: message)
        }
        let sorted = candidates.sorted { lhs, rhs in
            if definition.rule?.sort == "deadline" {
                let left = lhs.verificationExpiresAt ?? lhs.dateMs
                let right = rhs.verificationExpiresAt ?? rhs.dateMs
                return left < right
            }
            return lhs.dateMs > rhs.dateMs
        }
        let items = sorted.map { BoardItem(boardId: definition.id, message: $0) }
        let newCount = items.filter { $0.message.dateMs > nowMs - 86_400_000 && !$0.message.seen }.count
        return BoardView(definition: definition, items: items, total: items.count, newCount: newCount)
    }

    public static func matches(rule: BoardRule?, message: MailMessage) -> Bool {
        guard let rule else { return false }
        let includeMatch = rule.include.isEmpty || rule.include.allSatisfy { clauseMatches($0, message: message) }
        guard includeMatch else { return false }
        return !rule.exclude.contains { clauseMatches($0, message: message) }
    }

    private static func clauseMatches(_ clause: BoardClause, message: MailMessage) -> Bool {
        let haystack: String
        switch clause.field {
        case "subject": haystack = message.subject ?? ""
        case "sender": haystack = [message.from?.name ?? "", message.from?.address ?? ""].joined(separator: " ")
        case "account": haystack = message.accountId
        case "category": haystack = message.categoryId ?? ""
        case "deadline": haystack = String(message.verificationExpiresAt ?? message.dateMs)
        case "validity": haystack = "\(message.verificationExpiresAt ?? 0) \(message.verificationCode ?? "")"
        default: haystack = [message.subject ?? "", message.snippet ?? "", message.bodyText ?? "", message.aiSummary ?? ""].joined(separator: " ")
        }
        if clause.terms.isEmpty { return true }
        return clause.terms.contains { term in
            !term.isEmpty && haystack.range(of: term, options: [.caseInsensitive, .diacriticInsensitive]) != nil
        }
    }

    public static func localRule(for description: String) -> BoardRule {
        let normalized = description.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !normalized.isEmpty else { return BoardRule(include: []) }
        let lower = normalized.lowercased()
        var clauses: [BoardClause] = []
        let keywords = ["发票", "invoice", "receipt", "航班", "flight", "账单", "bill", "订单", "order", "验证码", "verification", "deadline", "截止"]
        for keyword in keywords where lower.contains(keyword.lowercased()) {
            clauses.append(BoardClause(field: keyword.contains("验证") || keyword.contains("verification") ? "validity" : "text", terms: [keyword]))
        }
        if clauses.isEmpty { clauses = [BoardClause(field: "text", terms: normalized.split(whereSeparator: { $0.isWhitespace }).map(String.init).filter { $0.count > 1 })] }
        return BoardRule(include: clauses, exclude: [], grouping: "none", sort: lower.contains("deadline") || lower.contains("截止") ? "deadline" : "newest")
    }

    public static func mergeDefinitions(_ incoming: [BoardDefinition], defaults: [BoardDefinition] = defaults()) -> [BoardDefinition] {
        var byId = Dictionary(uniqueKeysWithValues: defaults.map { ($0.id, $0) })
        for definition in incoming where definition.id != "award" { byId[definition.id] = definition }
        for definition in defaults {
            guard var saved = byId[definition.id] else { continue }
            saved.title = definition.title
            saved.icon = definition.icon
            saved.builtIn = true
            byId[definition.id] = saved
        }
        return byId.values.sorted { $0.position == $1.position ? $0.id < $1.id : $0.position < $1.position }
    }
}
