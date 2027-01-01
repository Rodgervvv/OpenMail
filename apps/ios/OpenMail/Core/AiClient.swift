import Foundation

public struct AiClassification: Codable, Hashable, Sendable {
    public var categoryId: String?
    public var priority: AiPriority?
    public var needsReply: Bool
    public var summary: String?
    public var verificationCode: String?

    public init(categoryId: String? = nil, priority: AiPriority? = nil, needsReply: Bool = false, summary: String? = nil, verificationCode: String? = nil) {
        self.categoryId = categoryId; self.priority = priority; self.needsReply = needsReply; self.summary = summary; self.verificationCode = verificationCode
    }
}

public actor AiClient {
    private let session: URLSession
    public init(session: URLSession = .shared) { self.session = session }

    public func testConnection(config: AiConfig, apiKey: String?) async throws -> String {
        try await generateText(config: config, apiKey: apiKey, system: "Reply with OK.", user: "Connection test")
    }

    public func classify(config: AiConfig, apiKey: String?, message: MailMessage, categories: [MailCategory]) async throws -> AiClassification {
        guard config.enabled else { throw OpenMailError.notConfigured }
        let categoryText = categories.map { "\($0.id): \($0.name) — \($0.instructions)" }.joined(separator: "\n")
        let system = "You classify email. Return only a JSON object with categoryId (string or null), priority (high, normal, or low), needsReply (boolean), summary (short string), and verificationCode (string or null). Verification-code mail must never be high priority."
        let user = "Categories:\n\(categoryText)\n\nSubject: \(message.subject ?? "")\nFrom: \(message.from?.address ?? "")\nText:\n\(message.bodyText ?? message.snippet ?? "")"
        let raw = try await generateText(config: config, apiKey: apiKey, system: system, user: user)
        var result = try parseClassification(raw)
        let localCode = MimeParser.extractVerificationCode((message.subject ?? "") + "\n" + (message.bodyText ?? message.snippet ?? ""))
        if let localCode { result.verificationCode = localCode; result.priority = result.priority == .high ? .normal : result.priority }
        if result.categoryId != nil && !categories.contains(where: { $0.id == result.categoryId }) { result.categoryId = nil }
        return result
    }

    public func summarize(config: AiConfig, apiKey: String?, message: MailMessage) async throws -> String {
        try await generateText(config: config, apiKey: apiKey, system: "Summarize this email in at most two sentences.", user: (message.subject ?? "") + "\n" + (message.bodyText ?? message.snippet ?? ""))
    }

    public func rewrite(config: AiConfig, apiKey: String?, text: String, instruction: String) async throws -> String {
        try await generateText(config: config, apiKey: apiKey, system: "Rewrite the user's email draft according to the instruction. Return only the rewritten draft.", user: "Instruction: \(instruction)\n\nDraft:\n\(text)")
    }

    public func draftReply(config: AiConfig, apiKey: String?, message: MailMessage, instruction: String = "Write a concise, helpful reply.") async throws -> String {
        try await generateText(config: config, apiKey: apiKey, system: "Draft a reply to the email. Return only the reply body.", user: "Instruction: \(instruction)\n\nOriginal email:\n\((message.subject ?? ""))\n\((message.bodyText ?? message.snippet ?? ""))")
    }

    public func generateText(config: AiConfig, apiKey: String?, system: String, user: String) async throws -> String {
        guard config.enabled || config.model.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty == false else { throw OpenMailError.notConfigured }
        guard !config.model.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { throw OpenMailError.invalidInput("AI model is required") }
        guard let url = endpoint(config) else { throw OpenMailError.invalidInput("Invalid AI endpoint") }
        var request = URLRequest(url: url)
        request.httpMethod = "POST"
        request.timeoutInterval = 45
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        applyHeaders(&request, config: config, apiKey: apiKey)
        request.httpBody = try JSONSerialization.data(withJSONObject: requestBody(config: config, system: system, user: user))
        let (data, response) = try await session.data(for: request)
        guard let http = response as? HTTPURLResponse else { throw OpenMailError.connection("No HTTP response") }
        guard (200..<300).contains(http.statusCode) else {
            let body = String(data: data, encoding: .utf8) ?? ""
            if http.statusCode == 401 || http.statusCode == 403 { throw OpenMailError.authentication("AI endpoint rejected the API key") }
            throw OpenMailError.protocolError("AI endpoint returned \(http.statusCode): \(body.prefix(240))")
        }
        guard let object = try JSONSerialization.jsonObject(with: data) as? [String: Any] else { throw OpenMailError.protocolError("AI response was not JSON") }
        guard let text = extractText(object, config: config) else { throw OpenMailError.protocolError("AI response contained no text") }
        return text
    }

    private func endpoint(_ config: AiConfig) -> URL? {
        let base = config.baseUrl.trimmingCharacters(in: .whitespacesAndNewlines).trimmingCharacters(in: CharacterSet(charactersIn: "/"))
        switch config.apiProtocol {
        case .openaiCompatible:
            if base.hasSuffix("/chat/completions") { return URL(string: base) }
            return URL(string: base + "/chat/completions")
        case .anthropic:
            if base.hasSuffix("/messages") { return URL(string: base) }
            return URL(string: base + "/messages")
        case .google:
            if base.contains(":generateContent") { return URL(string: base) }
            return URL(string: base + "/models/\(config.model.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? config.model):generateContent")
        }
    }

    private func applyHeaders(_ request: inout URLRequest, config: AiConfig, apiKey: String?) {
        switch config.apiProtocol {
        case .openaiCompatible:
            if config.authMode == "bearer", let apiKey, !apiKey.isEmpty { request.setValue("Bearer \(apiKey)", forHTTPHeaderField: "Authorization") }
            else if config.authMode == "x-api-key", let apiKey, !apiKey.isEmpty { request.setValue(apiKey, forHTTPHeaderField: "x-api-key") }
        case .anthropic:
            if let apiKey, !apiKey.isEmpty { request.setValue(apiKey, forHTTPHeaderField: "x-api-key") }
            request.setValue("2023-06-01", forHTTPHeaderField: "anthropic-version")
        case .google:
            if let apiKey, !apiKey.isEmpty { request.setValue(apiKey, forHTTPHeaderField: "x-goog-api-key") }
        }
        for line in config.extraHeaders.components(separatedBy: .newlines) {
            let trimmed = line.trimmingCharacters(in: .whitespacesAndNewlines)
            guard let colon = trimmed.firstIndex(of: ":") else { continue }
            let name = String(trimmed[..<colon]).trimmingCharacters(in: .whitespaces)
            let value = String(trimmed[trimmed.index(after: colon)...]).trimmingCharacters(in: .whitespaces).replacingOccurrences(of: "${apiKey}", with: apiKey ?? "")
            if !name.isEmpty { request.setValue(value, forHTTPHeaderField: name) }
        }
    }

    private func requestBody(config: AiConfig, system: String, user: String) -> [String: Any] {
        switch config.apiProtocol {
        case .openaiCompatible:
            return ["model": config.model, "temperature": 0.1, "max_tokens": 800, "messages": [["role": "system", "content": system], ["role": "user", "content": user]]]
        case .anthropic:
            return ["model": config.model, "max_tokens": 800, "system": system, "messages": [["role": "user", "content": user]]]
        case .google:
            return ["systemInstruction": ["parts": [["text": system]]], "contents": [["role": "user", "parts": [["text": user]]]], "generationConfig": ["temperature": 0.1]]
        }
    }

    private func extractText(_ object: [String: Any], config: AiConfig) -> String? {
        switch config.apiProtocol {
        case .openaiCompatible:
            guard let choices = object["choices"] as? [[String: Any]], let message = choices.first?["message"] as? [String: Any] else { return nil }
            if let text = message["content"] as? String { return text }
            if let parts = message["content"] as? [[String: Any]] { return parts.compactMap { $0["text"] as? String }.joined() }
            return nil
        case .anthropic:
            return (object["content"] as? [[String: Any]])?.compactMap { $0["text"] as? String }.joined()
        case .google:
            guard let candidates = object["candidates"] as? [[String: Any]], let content = candidates.first?["content"] as? [String: Any], let parts = content["parts"] as? [[String: Any]] else { return nil }
            return parts.compactMap { $0["text"] as? String }.joined()
        }
    }

    private func parseClassification(_ raw: String) throws -> AiClassification {
        let cleaned = raw.trimmingCharacters(in: .whitespacesAndNewlines).replacingOccurrences(of: "```json", with: "").replacingOccurrences(of: "```", with: "").trimmingCharacters(in: .whitespacesAndNewlines)
        let candidate: String
        if let first = cleaned.firstIndex(of: "{"), let last = cleaned.lastIndex(of: "}") { candidate = String(cleaned[first...last]) } else { candidate = cleaned }
        guard let data = candidate.data(using: .utf8) else { throw OpenMailError.protocolError("AI returned invalid JSON") }
        struct Payload: Decodable { var categoryId: String?; var priority: String?; var needsReply: Bool?; var summary: String?; var verificationCode: String? }
        let payload = try JSONDecoder().decode(Payload.self, from: data)
        return AiClassification(categoryId: payload.categoryId, priority: payload.priority.flatMap(AiPriority.init(rawValue:)), needsReply: payload.needsReply ?? false, summary: payload.summary, verificationCode: payload.verificationCode)
    }
}
