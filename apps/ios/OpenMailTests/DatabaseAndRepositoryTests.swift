import XCTest
@testable import OpenMail

final class DatabaseAndRepositoryTests: XCTestCase {
    func testCrossAccountSameUIDAndUIDValidityDoNotCollide() throws {
        let fixture = try TemporaryDatabase()
        defer { fixture.cleanup() }

        let a = message(accountId: "a", uid: 7, uidValidity: 1, subject: "A")
        let b = message(accountId: "b", uid: 7, uidValidity: 1, subject: "B")
        let reset = message(accountId: "a", uid: 7, uidValidity: 2, subject: "A reset")
        try fixture.database.upsertMessages([a, b, reset])

        let all = try fixture.database.messages()
        XCTAssertEqual(all.count, 3)
        XCTAssertEqual(Set(all.map(\.id)), Set([a.id, b.id, reset.id]))
        XCTAssertEqual(try fixture.database.message(a.id)?.subject, "A")
        XCTAssertEqual(try fixture.database.message(b.id)?.subject, "B")
        XCTAssertEqual(try fixture.database.message(reset.id)?.subject, "A reset")
    }

    func testDraftPersistsAcrossDatabaseReopen() throws {
        let fixture = try TemporaryDatabase()
        defer { fixture.cleanup() }
        let draft = EmailDraft(
            accountId: "account-a",
            to: [EmailAddress(name: "Recipient", address: "to@example.com")],
            subject: "Draft survives",
            bodyText: "Saved locally",
            revision: 4
        )
        try fixture.database.saveDraft(draft)

        let reopened = try MailDatabase(path: fixture.path)
        let drafts = try reopened.drafts()
        XCTAssertEqual(drafts.count, 1)
        XCTAssertEqual(drafts.first?.id, draft.id)
        XCTAssertEqual(drafts.first?.subject, "Draft survives")
        XCTAssertEqual(drafts.first?.revision, 4)
        reopened.close()
    }

    func testAddAccountVerifiesIncomingBeforeOutgoingBeforeSaving() async throws {
        let fixture = try TemporaryDatabase()
        defer { fixture.cleanup() }
        let transport = FakeTransport()
        let secrets = InMemorySecretStore()
        let repository = MailRepository(database: fixture.database, secrets: secrets, transport: transport)

        let account = try await repository.addAccount(draft(email: "first@example.com"))
        let calls = await transport.calls
        XCTAssertEqual(calls, [
            "incoming:first@example.com",
            "outgoing:first@example.com"
        ])
        let accounts = try await repository.accounts()
        XCTAssertEqual(accounts.map(\.id), [account.id])
        XCTAssertEqual(try secrets.get(SecretKeys.mailPassword(account.id)), "secret")
    }

    func testIncomingFailureDoesNotSaveAccountOrSecret() async throws {
        let fixture = try TemporaryDatabase()
        defer { fixture.cleanup() }
        let transport = FakeTransport()
        await transport.setIncomingError(.authentication("bad password"))
        let secrets = InMemorySecretStore()
        let repository = MailRepository(database: fixture.database, secrets: secrets, transport: transport)

        do {
            _ = try await repository.addAccount(draft(email: "broken@example.com"))
            XCTFail("Expected authentication failure")
        } catch let error as OpenMailError {
            XCTAssertEqual(error, .authentication("bad password"))
        }
        let accounts = try await repository.accounts()
        XCTAssertTrue(accounts.isEmpty)
        let calls = await transport.calls
        XCTAssertEqual(calls, ["incoming:broken@example.com"])
    }

    func testPartialAccountFailurePreservesSuccessfulMailAndRetriesOnlyAffectedAccount() async throws {
        let fixture = try TemporaryDatabase()
        defer { fixture.cleanup() }
        let transport = FakeTransport()
        let repository = MailRepository(database: fixture.database, secrets: InMemorySecretStore(), transport: transport)

        let a = try await repository.addAccount(draft(email: "a@example.com"))
        let b = try await repository.addAccount(draft(email: "b@example.com"))
        let aMessage = message(accountId: a.id, uid: 11, uidValidity: 1, subject: "From A")
        await transport.setMessages([aMessage], for: a.id)
        await transport.setFetchFailure(accountId: b.id, error: .authentication("expired password"))

        let first = await repository.refresh()
        XCTAssertEqual(first.added, 1)
        XCTAssertEqual(first.failed, 1)
        let snapshot = await repository.syncSnapshot
        XCTAssertEqual(snapshot.accounts.first(where: { $0.accountId == a.id })?.folders["inbox"]?.phase, "succeeded")
        XCTAssertEqual(snapshot.accounts.first(where: { $0.accountId == b.id })?.folders["inbox"]?.failure, .credentials)
        let cached = try await repository.messages(accountId: a.id, view: .inbox)
        XCTAssertEqual(cached.map(\.id), [aMessage.id])

        await transport.resetCalls()
        await transport.setFetchFailure(accountId: b.id, error: nil)
        let retry = await repository.refresh(MailFetchRequest(accountIds: [b.id], retry: true))
        XCTAssertEqual(retry.failed, 0)
        let retryCalls = await transport.calls
        XCTAssertFalse(retryCalls.isEmpty)
        XCTAssertTrue(retryCalls.allSatisfy { $0.contains(b.id) })
        XCTAssertFalse(retryCalls.contains { $0.contains(a.id) })
    }

    func testUnconfirmedSendIsNotRetriedAutomatically() async throws {
        let fixture = try TemporaryDatabase()
        defer { fixture.cleanup() }
        let transport = FakeTransport()
        let repository = MailRepository(database: fixture.database, secrets: InMemorySecretStore(), transport: transport)
        let account = try await repository.addAccount(draft(email: "sender@example.com"))
        await transport.setSendError(.sendUnconfirmed)
        let draft = EmailDraft(accountId: account.id, to: [EmailAddress(address: "to@example.com")], subject: "Test", bodyText: "Body")
        try fixture.database.saveDraft(draft)

        do {
            _ = try await repository.sendDraft(draft)
            XCTFail("Expected unconfirmed result")
        } catch let error as OpenMailError {
            XCTAssertEqual(error, .sendUnconfirmed)
        }
        XCTAssertEqual(try fixture.database.drafts().first(where: { $0.id == draft.id })?.status, "unknown")

        await transport.resetCalls()
        do {
            _ = try await repository.sendDraft(draft)
            XCTFail("Expected retry guard")
        } catch let error as OpenMailError {
            XCTAssertEqual(error, .sendUnconfirmed)
        }
        let calls = await transport.calls
        XCTAssertTrue(calls.isEmpty)
    }

    func testRejectedSendKeepsDraft() async throws {
        let fixture = try TemporaryDatabase()
        defer { fixture.cleanup() }
        let transport = FakeTransport()
        let repository = MailRepository(database: fixture.database, secrets: InMemorySecretStore(), transport: transport)
        let account = try await repository.addAccount(draft(email: "sender@example.com"))
        await transport.setSendError(.connection("connection reset"))
        let draft = EmailDraft(accountId: account.id, to: [EmailAddress(address: "to@example.com")], subject: "Keep me", bodyText: "Body")
        try fixture.database.saveDraft(draft)

        do {
            _ = try await repository.sendDraft(draft)
            XCTFail("Expected rejected send")
        } catch {
            XCTAssertNotNil(error as? OpenMailError)
        }
        let saved = try fixture.database.drafts().first(where: { $0.id == draft.id })
        XCTAssertEqual(saved?.status, "draft")
        XCTAssertEqual(saved?.subject, "Keep me")
        XCTAssertEqual(saved?.bodyText, "Body")
    }

    func testUnencryptedAccountIsRejectedBeforeAnyTransportCall() async throws {
        let fixture = try TemporaryDatabase()
        defer { fixture.cleanup() }
        let transport = FakeTransport()
        let secrets = InMemorySecretStore()
        let repository = MailRepository(database: fixture.database, secrets: secrets, transport: transport)
        var candidate = draft(email: "plain@example.com")
        candidate.imap.encryption = .none

        do {
            _ = try await repository.addAccount(candidate)
            XCTFail("Expected unencrypted account to be rejected")
        } catch let error as OpenMailError {
            XCTAssertTrue(error.localizedDescription.contains("SSL/TLS or STARTTLS"))
        }
        let calls = await transport.calls
        XCTAssertTrue(calls.isEmpty)
        let accounts = try await repository.accounts()
        XCTAssertTrue(accounts.isEmpty)
        XCTAssertNil(try secrets.get(SecretKeys.mailPassword(candidate.account.id)))
    }

    func testDraftCannotBeOverwrittenByOlderRevisionOrAfterSendingStarts() throws {
        let fixture = try TemporaryDatabase()
        defer { fixture.cleanup() }
        let draft = EmailDraft(accountId: "account-a", subject: "Latest", revision: 4)
        try fixture.database.saveDraft(draft)

        var stale = draft
        stale.subject = "Stale"
        stale.revision = 3
        try fixture.database.saveDraft(stale)
        XCTAssertEqual(try fixture.database.drafts().first?.subject, "Latest")

        let sending = try fixture.database.beginSending(draft, submitId: "submit-1")
        XCTAssertEqual(sending.status, "sending")

        var overwrite = draft
        overwrite.subject = "Overwrite"
        overwrite.revision = 5
        try fixture.database.saveDraft(overwrite)
        XCTAssertEqual(try fixture.database.drafts().first?.status, "sending")
        XCTAssertEqual(try fixture.database.drafts().first?.subject, "Latest")

        try fixture.database.finishSending(id: draft.id, submitId: "wrong-id", status: "sent")
        XCTAssertEqual(try fixture.database.drafts().first?.status, "sending")
        try fixture.database.finishSending(id: draft.id, submitId: "submit-1", status: "sent")
        XCTAssertEqual(try fixture.database.drafts().first?.status, "sent")
    }

    func testSubmittedOrStaleDraftCannotBeSentAgain() async throws {
        let fixture = try TemporaryDatabase()
        defer { fixture.cleanup() }
        let transport = FakeTransport()
        let repository = MailRepository(database: fixture.database, secrets: InMemorySecretStore(), transport: transport)
        let account = try await repository.addAccount(draft(email: "sender@example.com"))
        let draft = EmailDraft(
            accountId: account.id,
            to: [EmailAddress(address: "to@example.com")],
            subject: "One send only",
            bodyText: "Body",
            revision: 4
        )
        try fixture.database.saveDraft(draft)

        var stale = draft
        stale.revision = 3
        await transport.resetCalls()
        do {
            _ = try await repository.sendDraft(stale)
            XCTFail("Expected stale revision rejection")
        } catch let error as OpenMailError {
            XCTAssertEqual(error, .invalidInput("The draft changed. Open the latest revision before sending."))
        }
        let afterStale = await transport.calls
        XCTAssertTrue(afterStale.isEmpty)

        let outcome = try await repository.sendDraft(draft)
        XCTAssertEqual(outcome, .sent)
        await transport.resetCalls()
        do {
            _ = try await repository.sendDraft(draft)
            XCTFail("Expected submitted draft rejection")
        } catch let error as OpenMailError {
            XCTAssertEqual(error, .sendUnconfirmed)
        }
        let afterSubmitted = await transport.calls
        XCTAssertTrue(afterSubmitted.isEmpty)
    }

    func testVerificationMailNeverEntersImportantAndBoardCompletionIsIndependent() async throws {
        let fixture = try TemporaryDatabase()
        defer { fixture.cleanup() }
        let repository = MailRepository(database: fixture.database, secrets: InMemorySecretStore(), transport: FakeTransport())
        let mail = MailMessage(
            accountId: "a",
            folder: .inbox,
            uidValidity: 1,
            uid: 1,
            subject: "Your login code",
            from: EmailAddress(address: "security@example.com"),
            bodyText: "Your verification code is 123456",
            aiPriority: .high,
            aiNeedsReply: true,
            verificationCode: "123456",
            verificationPlatform: "Example"
        )
        let definitions = BoardEngine.defaults()
        let important = definitions.first { $0.id == "important" }!
        let pending = definitions.first { $0.id == "pending" }!
        let verification = definitions.first { $0.id == "verification" }!

        let importantView = try await repository.boardView(important, messages: [mail])
        let pendingView = try await repository.boardView(pending, messages: [mail])
        let verificationView = try await repository.boardView(verification, messages: [mail])
        XCTAssertTrue(importantView.items.isEmpty)
        XCTAssertEqual(pendingView.total, 0)
        XCTAssertEqual(verificationView.total, 1)

        let ordinary = message(accountId: "a", uid: 2, subject: "Important", aiPriority: .high, needsReply: true)
        try await repository.setBoardAction(important.id, message: ordinary, action: "complete")
        let completedImportant = try await repository.boardView(important, messages: [ordinary])
        let independentPending = try await repository.boardView(pending, messages: [ordinary])
        XCTAssertTrue(completedImportant.items.isEmpty)
        XCTAssertEqual(independentPending.total, 1)
    }

    func testSMTPMessageIdIsDeterministicAndHeadersResistInjection() async throws {
        let client = SMTPClient()
        let account = MailAccount(
            email: "sender@example.com",
            imap: ServerEndpoint(host: "imap.example.com", port: 993, encryption: .ssl),
            smtp: ServerEndpoint(host: "smtp.example.com", port: 465, encryption: .ssl)
        )
        let draft = EmailDraft(
            accountId: account.id,
            to: [EmailAddress(
                name: "Evil\r\nBcc: attacker@example.com",
                address: "to@example.com\r\nRCPT TO:<attacker@example.com>"
            )],
            cc: [EmailAddress(name: "中文\r\nX-Injected: 1", address: "cc@example.com")],
            subject: "Hello\r\nBcc: attacker@example.com",
            bodyText: "Body",
            inReplyToMessageId: "<parent@example.com>\r\nBcc: attacker@example.com",
            revision: 3,
            status: "sending",
            submitId: "submit-abc-123"
        )

        let first = await client.buildMessage(account: account, draft: draft)
        let second = await client.buildMessage(account: account, draft: draft)
        let headerBlock = first.components(separatedBy: "\r\n\r\n").first ?? ""
        let headerLines = headerBlock.components(separatedBy: "\r\n")

        XCTAssertTrue(headerLines.contains("Message-ID: <submit-abc-123@openmail.local>"))
        XCTAssertTrue(second.contains("Message-ID: <submit-abc-123@openmail.local>"))
        XCTAssertTrue(headerLines.contains("From: sender@example.com"))
        XCTAssertTrue(headerLines.contains("To: \"Evil\" <to@example.com>"))
        XCTAssertTrue(headerLines.contains("Cc: \"=?UTF-8?B?5Lit5paH?=\" <cc@example.com>"))
        XCTAssertTrue(headerLines.contains("In-Reply-To: <parent@example.com>"))
        XCTAssertTrue(headerLines.contains("References: <parent@example.com>"))
        XCTAssertFalse(headerLines.contains { $0.lowercased().hasPrefix("bcc:") })
        XCTAssertFalse(headerLines.contains { $0.lowercased().hasPrefix("x-injected:") })
        XCTAssertFalse(headerLines.contains(""))
        XCTAssertFalse(headerBlock.contains("\rBcc:"))

        var hostileSubmit = draft
        hostileSubmit.submitId = "Bad Submit\r\nX: y"
        let sanitizedSubmit = await client.buildMessage(account: account, draft: hostileSubmit)
        XCTAssertTrue(sanitizedSubmit.contains("Message-ID: <badsubmitxy@openmail.local>"))

        XCTAssertFalse(MimeEncoder.encodedHeader("Hi\r\nBcc: x@example.com").contains("\n"))
    }

    func testMailStreamRejectsUnencryptedConnections() async {
        for encryption in [MailEncryption.none, .plain] {
            let stream = MailStream(host: "127.0.0.1", port: 1, encryption: encryption)
            do {
                try await stream.connect()
                XCTFail("Expected unencrypted stream to be rejected")
            } catch let error as OpenMailError {
                XCTAssertTrue(error.localizedDescription.contains("Unencrypted"), error.localizedDescription)
            } catch {
                XCTFail("Unexpected error: \(error)")
            }
        }
    }

    private func draft(email: String) -> AccountDraft {
        AccountDraft(
            email: email,
            providerId: "custom",
            imap: ServerEndpoint(host: "imap.example.com", port: 993, encryption: .ssl),
            smtp: ServerEndpoint(host: "smtp.example.com", port: 465, encryption: .ssl),
            password: "secret"
        )
    }

    private func message(
        accountId: String,
        uid: Int64,
        uidValidity: Int64 = 1,
        subject: String,
        aiPriority: AiPriority? = nil,
        needsReply: Bool = false
    ) -> MailMessage {
        MailMessage(
            accountId: accountId,
            folder: .inbox,
            uidValidity: uidValidity,
            uid: uid,
            subject: subject,
            from: EmailAddress(address: "sender@example.com"),
            snippet: subject,
            bodyText: subject,
            aiPriority: aiPriority,
            aiNeedsReply: needsReply
        )
    }
}

private struct TemporaryDatabase {
    let path: String
    let database: MailDatabase

    init() throws {
        path = FileManager.default.temporaryDirectory
            .appendingPathComponent("OpenMailTests-\(UUID().uuidString).sqlite")
            .path
        database = try MailDatabase(path: path)
    }

    func cleanup() {
        database.close()
        for suffix in ["", "-wal", "-shm"] {
            let file = path + suffix
            if FileManager.default.fileExists(atPath: file) {
                try? FileManager.default.removeItem(atPath: file)
            }
        }
    }
}

private actor FakeTransport: MailTransport {
    var calls: [String] = []
    private var incomingError: OpenMailError?
    private var outgoingError: OpenMailError?
    private var fetchFailures: [String: OpenMailError] = [:]
    private var fixtures: [String: [MailMessage]] = [:]
    private var sendError: OpenMailError?

    func setIncomingError(_ error: OpenMailError?) { incomingError = error }
    func setOutgoingError(_ error: OpenMailError?) { outgoingError = error }
    func setFetchFailure(accountId: String, error: OpenMailError?) { fetchFailures[accountId] = error }
    func setMessages(_ messages: [MailMessage], for accountId: String) { fixtures[accountId] = messages }
    func setSendError(_ error: OpenMailError?) { sendError = error }
    func resetCalls() { calls.removeAll() }

    func verifyIncoming(account: MailAccount, password: String) async throws {
        calls.append("incoming:\(account.email)")
        if let incomingError { throw incomingError }
    }

    func verifyOutgoing(account: MailAccount, password: String) async throws {
        calls.append("outgoing:\(account.email)")
        if let outgoingError { throw outgoingError }
    }

    func fetch(account: MailAccount, password: String, folder: MessageFolder, limit: Int) async throws -> [MailMessage] {
        calls.append("fetch:\(account.id):\(folder.rawValue)")
        if let failure = fetchFailures[account.id] { throw failure }
        guard folder == .inbox else { return [] }
        return fixtures[account.id] ?? []
    }

    func fetchMessage(account: MailAccount, password: String, folder: MessageFolder, uid: Int64) async throws -> MailMessage? {
        calls.append("fetchMessage:\(account.id):\(uid)")
        return fixtures[account.id]?.first { $0.uid == uid }
    }

    func setSeen(account: MailAccount, password: String, folder: MessageFolder, uid: Int64, seen: Bool) async throws {
        calls.append("seen:\(account.id):\(uid):\(seen)")
    }

    func setFlagged(account: MailAccount, password: String, folder: MessageFolder, uid: Int64, flagged: Bool) async throws {
        calls.append("flagged:\(account.id):\(uid):\(flagged)")
    }

    func move(account: MailAccount, password: String, folder: MessageFolder, uid: Int64, target: String) async throws {
        calls.append("move:\(account.id):\(uid):\(target)")
    }

    func send(account: MailAccount, password: String, draft: EmailDraft) async throws {
        calls.append("send:\(account.id):\(draft.id)")
        if let sendError { throw sendError }
    }
}
