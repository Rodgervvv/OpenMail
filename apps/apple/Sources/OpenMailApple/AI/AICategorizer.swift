import Foundation

/// One AI provider configuration. The app never hardcodes a vendor: the user
/// picks the protocol, base URL, model and auth in Settings, exactly like the
/// Electron build.
public struct AIProviderConfig: Codable, Sendable {
    public enum ProtocolKind: String, Codable, CaseIterable, Sendable {
        case openaiCompatible = "openai-compatible"
        case anthropic
        case google

        public var title: String {
            switch self {
            case .openaiCompatible: "OpenAI-compatible"
            case .anthropic: "Anthropic"
            case .google: "Google Gemini"
            }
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

    public init(kind: ProtocolKind = .openaiCompatible,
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

    public static let anthropicDefault = AIProviderConfig(
        kind: .anthropic, baseURL: "https://api.anthropic.com",
        model: "claude-sonnet-5-5", auth: .xApiKey, maxTokens: 700)

    public static let openAIDefault = AIProviderConfig()

    public static let googleDefault = AIProviderConfig(
        kind: .google, baseURL: "https://generativelanguage.googleapis.com",
        model: "gemini-2.5-pro", auth: .xApiKey, maxTokens: 700)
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
        switch config.kind {
        case .openaiCompatible:
            return try await openAICompatible(system: system, user: user, config: config, apiKey: apiKey)
        case .anthropic:
            return try await anthropic(system: system, user: user, config: config, apiKey: apiKey)
        case .google:
            return try await google(system: system, user: user, config: config, apiKey: apiKey)
        }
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
        if config.kind == .anthropic { request.setValue("2023-06-01", forHTTPHeaderField: "anthropic-version") }
        request.httpBody = try JSONSerialization.data(withJSONObject: body)
        return request
    }

    private func send(_ request: URLRequest) async throws -> [String: Any] {
        let (data, response) = try await URLSession.shared.data(for: request)
        guard let http = response as? HTTPURLResponse, (200..<300).contains(http.statusCode) else {
            let text = String(data: data, encoding: .utf8) ?? ""
            throw AIError.http((response as? HTTPURLResponse)?.statusCode ?? 0, String(text.prefix(300)))
        }
        guard let json = try JSONSerialization.jsonObject(with: data) as? [String: Any] else {
            throw AIError.badResponse
        }
        return json
    }

    private func openAICompatible(system: String, user: String, config: AIProviderConfig, apiKey: String) async throws -> String {
        let body: [String: Any] = [
            "model": config.model,
            "max_tokens": config.maxTokens,
            "messages": [
                ["role": "system", "content": system],
                ["role": "user", "content": user]
            ]
        ]
        let json = try await send(try request(path: "chat/completions", body: body, config: config, apiKey: apiKey))
        if let usage = json["usage"] as? [String: Any] {
            await record(usage)
        }
        guard let choices = json["choices"] as? [[String: Any]],
              let content = (choices.first?["message"] as? [String: Any])?["content"] as? String else {
            throw AIError.badResponse
        }
        return content
    }

    private func anthropic(system: String, user: String, config: AIProviderConfig, apiKey: String) async throws -> String {
        let body: [String: Any] = [
            "model": config.model,
            "max_tokens": config.maxTokens,
            "system": system,
            "messages": [["role": "user", "content": user]]
        ]
        let json = try await send(try request(path: "v1/messages", body: body, config: config, apiKey: apiKey))
        if let usage = json["usage"] as? [String: Any] {
            await record(usage, keys: ("input_tokens", "output_tokens"))
        }
        guard let content = json["content"] as? [[String: Any]],
              let text = content.first(where: { $0["type"] as? String == "text" })?["text"] as? String else {
            throw AIError.badResponse
        }
        return text
    }

    private func google(system: String, user: String, config: AIProviderConfig, apiKey: String) async throws -> String {
        var request = try request(path: "v1beta/models/\(config.model):generateContent",
                                  body: [:], config: config, apiKey: apiKey)
        request.setValue(apiKey, forHTTPHeaderField: "x-goog-api-key")
        request.setValue(nil, forHTTPHeaderField: "x-api-key")
        let body: [String: Any] = [
            "systemInstruction": ["parts": [["text": system]]],
            "contents": [["role": "user", "parts": [["text": user]]]],
            "generationConfig": ["maxOutputTokens": config.maxTokens]
        ]
        request.httpBody = try JSONSerialization.data(withJSONObject: body)
        let json = try await send(request)
        if let meta = json["usageMetadata"] as? [String: Any] {
            await record(meta, keys: ("promptTokenCount", "candidatesTokenCount"))
        }
        guard let candidates = json["candidates"] as? [[String: Any]],
              let parts = (candidates.first?["content"] as? [String: Any])?["parts"] as? [[String: Any]],
              let text = parts.first?["text"] as? String else {
            throw AIError.badResponse
        }
        return text
    }

    private func record(_ usage: [String: Any], keys: (String, String) = ("prompt_tokens", "completion_tokens")) async {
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
        public var errorDescription: String? {
            switch self {
            case .badURL: "The AI base URL is not valid."
            case .badResponse: "The AI provider returned an unexpected response."
            case .http(let code, let message): "AI request failed (\(code)): \(message)"
            }
        }
    }
}
