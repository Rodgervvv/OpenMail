import Foundation
import XCTest
@testable import OpenMailApple

/// The three wire protocols were chosen by endpoint name rather than vendor,
/// so these tests pin down the request body and response parsing for each.
final class AIProviderTests: XCTestCase {
    // MARK: - Protocol model

    func testProtocolCasesAndPresets() {
        XCTAssertEqual(AIProviderConfig.ProtocolKind.allCases,
                       [.chatCompletions, .responses, .messages])
        XCTAssertEqual(AIProviderConfig.ProtocolKind.chatCompletions.defaultAuth, .bearer)
        XCTAssertEqual(AIProviderConfig.ProtocolKind.responses.defaultAuth, .bearer)
        XCTAssertEqual(AIProviderConfig.ProtocolKind.messages.defaultAuth, .xApiKey)

        // Selecting a protocol resets the form to that protocol's preset.
        XCTAssertEqual(AIProviderConfig.preset(for: .chatCompletions).baseURL,
                       "https://api.openai.com/v1")
        XCTAssertEqual(AIProviderConfig.preset(for: .responses).baseURL,
                       "https://api.openai.com/v1")
        let messages = AIProviderConfig.preset(for: .messages)
        XCTAssertEqual(messages.baseURL, "https://api.anthropic.com")
        XCTAssertEqual(messages.auth, .xApiKey)
    }

    /// Configs saved by the previous build are not migrated: their protocol
    /// strings fail to decode, and the caller falls back to Chat Completions.
    func testLegacyProtocolStringsDoNotDecode() {
        let legacy = """
            {"kind":"openai-compatible","baseURL":"https://example.test/v1",
             "model":"m","auth":"bearer","maxTokens":700}
            """
        XCTAssertThrowsError(
            try JSONDecoder().decode(AIProviderConfig.self, from: Data(legacy.utf8))
        )
    }

    func testConfigRoundTrips() throws {
        for kind in AIProviderConfig.ProtocolKind.allCases {
            let config = AIProviderConfig.preset(for: kind)
            let data = try JSONEncoder().encode(config)
            XCTAssertEqual(try JSONDecoder().decode(AIProviderConfig.self, from: data).kind, kind)
        }
    }

    // MARK: - Wire formats

    func testPathsAndUsageKeys() {
        XCTAssertEqual(AIWire.forKind(.chatCompletions).path, "chat/completions")
        XCTAssertEqual(AIWire.forKind(.responses).path, "responses")
        XCTAssertEqual(AIWire.forKind(.messages).path, "v1/messages")
        XCTAssertEqual(AIWire.forKind(.chatCompletions).usageKeys.0, "prompt_tokens")
        XCTAssertEqual(AIWire.forKind(.responses).usageKeys.0, "input_tokens")
        XCTAssertEqual(AIWire.forKind(.messages).usageKeys.1, "output_tokens")
    }

    func testChatCompletionsPayload() {
        let wire = AIWire.forKind(.chatCompletions)
        let body = wire.payload(system: "sys", user: "usr", config: .chatCompletionsDefault)
        XCTAssertEqual(body["model"] as? String, "gpt-4o-mini")
        XCTAssertNotNil(body["max_tokens"])
        let messages = body["messages"] as? [[String: String]]
        XCTAssertEqual(messages?.first?["role"], "system")
        XCTAssertEqual(messages?.last?["role"], "user")
    }

    /// Responses must not reuse Chat Completions fields: `messages` would be
    /// ignored by the endpoint, and `max_tokens` is rejected.
    func testResponsesPayload() {
        let wire = AIWire.forKind(.responses)
        let body = wire.payload(system: "sys", user: "usr", config: .responsesDefault)
        XCTAssertEqual(body["instructions"] as? String, "sys")
        XCTAssertEqual(body["input"] as? String, "usr")
        XCTAssertNotNil(body["max_output_tokens"])
        XCTAssertNil(body["messages"])
        XCTAssertNil(body["max_tokens"])
    }

    func testMessagesPayload() {
        let wire = AIWire.forKind(.messages)
        let body = wire.payload(system: "sys", user: "usr", config: .messagesDefault)
        XCTAssertEqual(body["system"] as? String, "sys")
        XCTAssertNil(body["instructions"])
        let messages = body["messages"] as? [[String: String]]
        XCTAssertEqual(messages?.count, 1)
        XCTAssertEqual(messages?.first?["role"], "user")
    }

    // MARK: - Response parsing

    func testChatCompletionsResponseExtraction() throws {
        let json: [String: Any] = ["choices": [["message": ["content": "hello"]]]]
        XCTAssertEqual(try AIWire.forKind(.chatCompletions).extractText(from: json), "hello")
    }

    /// The raw API has no top-level `output_text`; text lives in the output
    /// items. Parts from several items concatenate in order.
    func testResponsesResponseExtractionConcatenatesParts() throws {
        let json: [String: Any] = ["output": [
            ["type": "message", "content": [
                ["type": "output_text", "text": "a"],
                ["type": "output_text", "text": "b"]
            ]],
            ["type": "message", "content": [["type": "output_text", "text": "c"]]]
        ]]
        XCTAssertEqual(try AIWire.forKind(.responses).extractText(from: json), "abc")
    }

    func testResponsesFallsBackToOutputText() throws {
        let json: [String: Any] = ["output_text": "only"]
        XCTAssertEqual(try AIWire.forKind(.responses).extractText(from: json), "only")
    }

    func testMessagesResponseExtractionSkipsNonTextBlocks() throws {
        let json: [String: Any] = ["content": [
            ["type": "thinking", "thinking": "hmm"],
            ["type": "text", "text": "answer"]
        ]]
        XCTAssertEqual(try AIWire.forKind(.messages).extractText(from: json), "answer")
    }

    func testEmptyResponsesThrow() {
        XCTAssertThrowsError(try AIWire.forKind(.responses).extractText(from: [:]))
        XCTAssertThrowsError(try AIWire.forKind(.chatCompletions).extractText(from: [:]))
        XCTAssertThrowsError(try AIWire.forKind(.messages).extractText(from: [:]))
    }
}
