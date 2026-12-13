import Foundation

/// One AI provider configuration. The app never hardcodes a vendor: the user
/// picks the protocol, base URL, model and auth in Settings, exactly like the
/// Electron build.
public struct AIProviderConfig: Codable, Sendable {
    /// The three wire protocols a provider can speak. The family is named by
    /// the endpoint (`chat/completions`, `responses`, `messages`), not by a
    /// vendor: any gateway that implements one of these works.
    public enum ProtocolKind: String, Codable, CaseIterable, Sendable {
        case chatCompletions = "chat-completions"
        case responses
        case messages

        public var title: String {
            switch self {
            case .chatCompletions: "Chat Completions"
            case .responses: "Responses"
            case .messages: "Messages"
            }
        }

        /// The protocol family, shown under the name (e.g. "OpenAI compatible").
        public var familyKey: String {
            switch self {
            case .chatCompletions, .responses: "ai.familyOpenAI"
            case .messages: "ai.familyAnthropic"
            }
        }

        /// Who the protocol is meant for, mirroring the reference card copy.
        public var recommenderKey: String {
            switch self {
            case .chatCompletions: "ai.recommendChatCompletions"
            case .responses: "ai.recommendResponses"
            case .messages: "ai.recommendMessages"
            }
        }

        /// Auth the protocol expects. Messages always uses `x-api-key`;
        /// Chat Completions and Responses default to a bearer token but can
        /// be overridden per provider.
        public var defaultAuth: AuthMode {
            self == .messages ? .xApiKey : .bearer
        }
    }
    public enum AuthMode: String, Codable, CaseIterable, Sendable {
        case bearer, xApiKey, none
        public var title: String {
            switch self {
            case .bearer: "Bearer token"
            case .xApiKey: "x-api-key header"
            case .none: "No auth"
            }
        }
    }

    public var kind: ProtocolKind
    public var baseURL: String
    public var model: String
    public var auth: AuthMode
    public var maxTokens: Int

    public init(kind: ProtocolKind = .chatCompletions,
                baseURL: String = "https://api.openai.com/v1",
                model: String = "gpt-4o-mini",
                auth: AuthMode = .bearer,
                maxTokens: Int = 700) {
        self.kind = kind
        self.baseURL = baseURL
        self.model = model
        self.auth = auth
        self.maxTokens = maxTokens
    }

    /// Presets per protocol. Tolerates unknown stored values: anything that
    /// fails to decode falls back to the Chat Completions preset, per the
    /// "no migration" choice.
    public static let chatCompletionsDefault = AIProviderConfig()

    public static let responsesDefault = AIProviderConfig(
        kind: .responses, baseURL: "https://api.openai.com/v1",
        model: "gpt-4.1", auth: .bearer, maxTokens: 700)

    public static let messagesDefault = AIProviderConfig(
        kind: .messages, baseURL: "https://api.anthropic.com",
        model: "claude-sonnet-5-5", auth: .xApiKey, maxTokens: 700)

    /// Convenience alias used by callers that just need "the default config".
    public static let openAIDefault = chatCompletionsDefault

    public static func preset(for kind: ProtocolKind) -> AIProviderConfig {
        switch kind {
        case .chatCompletions: chatCompletionsDefault
        case .responses: responsesDefault
        case .messages: messagesDefault
        }
    }
}

/// Categorizes and summarizes. Uses the user's configured provider; if none is
/// set, the feature is simply off and messages stay uncategorized.
public actor AICategorizer {
    private let config: AIProviderConfig?
    private let apiKey: String?
    private let store: MailStore

    public init(config: AIProviderConfig?, apiKey: String?, store: MailStore) {
        self.config = config
        self.apiKey = apiKey
        self.store = store
    }

    public var isEnabled: Bool { config != nil && apiKey?.isEmpty == false }

    /// Asks the configured endpoint for its model list. OpenAI-family
    /// endpoints share `GET {base}/models`; Anthropic exposes
    /// `GET {base}/v1/models`. Returns model ids in the order the provider
    /// gives them, so the newest/first entry can be suggested.
    public static func listModels(config: AIProviderConfig, apiKey: String) async throws -> [String] {
        let path = config.kind == .messages ? "v1/models" : "models"
        guard let url = URL(string: config.baseURL.hasSuffix("/") ? config.baseURL + path : config.baseURL + "/" + path) else {
            throw AIError.badURL
        }
        var request = URLRequest(url: url)
        request.httpMethod = "GET"
        switch config.auth {
        case .bearer: request.setValue("Bearer \(apiKey)", forHTTPHeaderField: "Authorization")
        case .xApiKey: request.setValue(apiKey, forHTTPHeaderField: "x-api-key")
        case .none: break
        }
        if config.kind == .messages { request.setValue("2023-06-01", forHTTPHeaderField: "anthropic-version") }

        let (data, response) = try await URLSession.shared.data(for: request)
        guard let http = response as? HTTPURLResponse, (200..<300).contains(http.statusCode) else {
            throw AIError.http(status: (response as? HTTPURLResponse)?.statusCode ?? 0, data: data)
        }
        guard let json = try JSONSerialization.jsonObject(with: data) as? [String: Any] else {
            throw AIError.badResponse
        }
        // Both shapes are `{ "data": [ { "id": "..." }, ... ] }`; pick out
        // the ids without relying on decoder types.
        guard let rows = json["data"] as? [[String: Any]] else { throw AIError.badResponse }
        return rows.compactMap { $0["id"] as? String }
    }

    public struct Verdict: Sendable, Codable {
        public var categoryName: String?
        public var summary: String?
        public var priority: String?
    }

    /// Assigns categories for a batch of messages, one call per message to
    /// keep prompts small and failures isolated.
    public func categorize(messages: [MailMessage], categories: [MailCategory]) async {
        guard isEnabled, !categories.isEmpty else { return }
        for message in messages.prefix(30) {
            do {
                if let verdict = try await categorizeOne(message, categories: categories) {
                    let matched = categories.first { $0.name.caseInsensitiveCompare(verdict.categoryName ?? "") == .orderedSame }
                        ?? categories.first { verdict.categoryName?.contains($0.name) == true }
                    try await store.setCategory(
                        accountId: message.accountId,
                        uidValidity: message.uidValidity,
                        uid: message.uid,
                        categoryId: matched?.id,
                        summary: verdict.summary,
                        priority: verdict.priority.flatMap(AiPriority.init(rawValue:))
                    )
                }
            } catch {
                // One failed call must not stop the batch.
                continue
            }
        }
    }

    public func categorizeOne(_ message: MailMessage, categories: [MailCategory]) async throws -> Verdict? {
        guard isEnabled, let config, let apiKey else { return nil }
        let rules = categories.map { "- \($0.name): \($0.prompt.isEmpty ? $0.name : $0.prompt)" }.joined(separator: "\n")
        let system = """
            You sort email. Given the message below and this list of categories, reply with JSON only:
            {"category": "<one category name or null>", "summary": "<one sentence>", "priority": "high"|"normal"|"low"}
            Choose the single best category. If none fits, category is null.
            """
        let body = """
            Categories:
            \(rules)

            From: \(message.from?.address ?? "")
            Subject: \(message.subject ?? "")
            Body: \(String((message.textBody ?? message.snippet ?? "").prefix(2500)))
            """
        let reply = try await complete(system: system, user: body, config: config, apiKey: apiKey)
        return parseVerdict(reply)
    }

    /// On-demand summary of an existing message for the reader.
    public func summarize(_ message: MailMessage) async -> String? {
        guard isEnabled, let config, let apiKey else { return nil }
        let system = "Summarize the email in 2-3 sentences. Reply with the summary text only."
        let body = """
            Subject: \(message.subject ?? "")
            From: \(message.from?.displayName ?? "")
            \(String((message.textBody ?? message.snippet ?? "").prefix(4000)))
            """
        return try? await complete(system: system, user: body, config: config, apiKey: apiKey)
    }

    /// A short bullet digest of the messages currently in view.
    public func digest(messages: [MailMessage]) async -> [String]? {
        guard isEnabled, let config, let apiKey, !messages.isEmpty else { return nil }
        let previews = messages.prefix(25).map { message in
            "- From \(message.from?.displayName ?? "") | \(message.subject ?? ""): " +
            String((message.textBody ?? message.snippet ?? "").prefix(180))
        }.joined(separator: "\n")
        let system = """
            Summarize the batch of emails below as 2-4 short bullet points in JSON:
            {"points": ["...", "..."]}
            Write in the same language as the messages. No preamble.
            """
        let reply = try? await complete(system: system, user: previews, config: config, apiKey: apiKey)
        guard let reply else { return nil }
        let json = reply.trimmingCharacters(in: .whitespacesAndNewlines)
        guard let start = json.firstIndex(of: "{"), let end = json.lastIndex(of: "}"),
              let data = String(json[start...end]).data(using: .utf8),
              let decoded = try? JSONDecoder().decode([String: [String]].self, from: data) else {
            return nil
        }
        return decoded["points"]
    }

    /// Draft a reply in the user's voice given the thread message.
    public func draftReply(to message: MailMessage, instruction: String) async -> String? {
        guard isEnabled, let config, let apiKey else { return nil }
        let system = "Write a short, natural email reply in the same language as the original. \(instruction)"
        let body = """
            Original from \(message.from?.displayName ?? ""):
            \(String((message.textBody ?? message.snippet ?? "").prefix(3000)))
            """
        return try? await complete(system: system, user: body, config: config, apiKey: apiKey)
    }

    // MARK: - Provider HTTP

    private func complete(system: String, user: String, config: AIProviderConfig, apiKey: String) async throws -> String {
        let wire = AIWire.forKind(config.kind)
        let body = wire.payload(system: system, user: user, config: config)
        let json = try await send(try request(path: wire.path, body: body, config: config, apiKey: apiKey))
        if let usage = json["usage"] as? [String: Any] {
            await record(usage, keys: wire.usageKeys)
        }
        return try wire.extractText(from: json)
    }

    private func request(path: String, body: [String: Any], config: AIProviderConfig, apiKey: String) throws -> URLRequest {
        guard let url = URL(string: config.baseURL.hasSuffix("/") ? config.baseURL + path : config.baseURL + "/" + path) else {
            throw AIError.badURL
        }
        var request = URLRequest(url: url)
        request.httpMethod = "POST"
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        switch config.auth {
        case .bearer: request.setValue("Bearer \(apiKey)", forHTTPHeaderField: "Authorization")
        case .xApiKey: request.setValue(apiKey, forHTTPHeaderField: "x-api-key")
        case .none: break
        }
        if config.kind == .messages { request.setValue("2023-06-01", forHTTPHeaderField: "anthropic-version") }
        request.httpBody = try JSONSerialization.data(withJSONObject: body)
        return request
    }

    private func send(_ request: URLRequest) async throws -> [String: Any] {
        let (data, response) = try await URLSession.shared.data(for: request)
        guard let http = response as? HTTPURLResponse, (200..<300).contains(http.statusCode) else {
            throw AIError.http(status: (response as? HTTPURLResponse)?.statusCode ?? 0, data: data)
        }
        guard let json = try JSONSerialization.jsonObject(with: data) as? [String: Any] else {
            throw AIError.badResponse
        }
        return json
    }

    private func record(_ usage: [String: Any], keys: (String, String)) async {
        let prompt = (usage[keys.0] as? Int) ?? (usage[keys.0] as? NSNumber)?.intValue ?? 0
        let completion = (usage[keys.1] as? Int) ?? (usage[keys.1] as? NSNumber)?.intValue ?? 0
        try? await store.recordUsage(kind: "categorize", prompt: prompt, completion: completion)
    }

    private func parseVerdict(_ reply: String) -> Verdict? {
        let trimmed = reply.trimmingCharacters(in: .whitespacesAndNewlines)
        let jsonText: String
        if let start = trimmed.firstIndex(of: "{"), let end = trimmed.lastIndex(of: "}") {
            jsonText = String(trimmed[start...end])
        } else {
            jsonText = trimmed
        }
        guard let data = jsonText.data(using: .utf8),
              let decoded = try? JSONDecoder().decode(Verdict.self, from: data) else { return nil }
        return decoded
    }

    public enum AIError: Error, LocalizedError {
        case badURL, badResponse
        case http(Int, String)

        /// Providers return an error envelope (`{"error": {"message": ...}}`)
        /// or, on proxied gateways, plain text. Surface the short message
        /// rather than dumping the whole JSON body into the form.
        static func http(status: Int, data: Data) -> AIError {
            if let json = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
               let error = json["error"] as? [String: Any],
               let message = error["message"] as? String, !message.isEmpty {
                return .http(status, String(message.prefix(200)))
            }
            let text = String(data: data, encoding: .utf8) ?? ""
            return .http(status, String(text.prefix(200)))
        }

        public var errorDescription: String? {
            switch self {
            case .badURL: "The AI base URL is not valid."
            case .badResponse: "The AI provider returned an unexpected response."
            case .http(let code, let message): "AI request failed (\(code)): \(message)"
            }
        }
    }
}

/// The wire-level differences between the three protocols: request path,
/// request body, response shape and usage field names. Kept as plain values
/// so the shapes can be unit-tested without a network.
public struct AIWire: Sendable {
    public let path: String
    public let usageKeys: (String, String)

    public static func forKind(_ kind: AIProviderConfig.ProtocolKind) -> AIWire {
        switch kind {
        case .chatCompletions:
            AIWire(path: "chat/completions", usageKeys: ("prompt_tokens", "completion_tokens"))
        case .responses:
            AIWire(path: "responses", usageKeys: ("input_tokens", "output_tokens"))
        case .messages:
            AIWire(path: "v1/messages", usageKeys: ("input_tokens", "output_tokens"))
        }
    }

    public func payload(system: String, user: String, config: AIProviderConfig) -> [String: Any] {
        switch config.kind {
        case .chatCompletions:
            [
                "model": config.model,
                "max_tokens": config.maxTokens,
                "messages": [
                    ["role": "system", "content": system],
                    ["role": "user", "content": user]
                ]
            ]
        case .responses:
            // OpenAI's Responses API: instructions + input instead of a
            // chat-style messages array, and max_output_tokens.
            [
                "model": config.model,
                "max_output_tokens": config.maxTokens,
                "instructions": system,
                "input": user
            ]
        case .messages:
            // Anthropic Messages: top-level system, user-only messages.
            [
                "model": config.model,
                "max_tokens": config.maxTokens,
                "system": system,
                "messages": [["role": "user", "content": user]]
            ]
        }
    }

    public func extractText(from json: [String: Any]) throws -> String {
        switch path {
        case "chat/completions":
            guard let choices = json["choices"] as? [[String: Any]],
                  let content = (choices.first?["message"] as? [String: Any])?["content"] as? String else {
                throw AICategorizer.AIError.badResponse
            }
            return content
        case "responses":
            // The raw API has no top-level `output_text` (that is an SDK
            // convenience); concatenate the text parts of the output items.
            if let output = json["output"] as? [[String: Any]] {
                let parts = output.flatMap { item -> [String] in
                    guard let content = item["content"] as? [[String: Any]] else { return [] }
                    return content.compactMap { $0["text"] as? String }
                }
                if !parts.isEmpty { return parts.joined() }
            }
            if let text = json["output_text"] as? String { return text }
            throw AICategorizer.AIError.badResponse
        default:
            guard let content = json["content"] as? [[String: Any]],
                  let text = content.first(where: { $0["type"] as? String == "text" })?["text"] as? String else {
                throw AICategorizer.AIError.badResponse
            }
            return text
        }
    }
}
