import XCTest
@testable import OpenMail

final class ContractAndParserTests: XCTestCase {
    func testProviderCatalogMatchesDesktopContract() throws {
        let catalog = try ProviderCatalog()
        XCTAssertEqual(catalog.presets.count, 22)
        XCTAssertEqual(catalog.groups.count, 2)
        XCTAssertEqual(catalog.detect(email: "person@gmail.com")?.id, "gmail")
        XCTAssertEqual(catalog.detect(email: "person@qq.com")?.id, "qq")
        XCTAssertEqual(catalog.preset("icloud")?.imap?.host, "imap.mail.me.com")
        XCTAssertEqual(catalog.preset("outlook")?.smtp?.encryption, .starttls)
        XCTAssertNil(catalog.detect(email: "person@example.invalid"))
    }

    func testMessageCatalogHasBothLanguages() throws {
        let catalog = try MessageCatalog()
        XCTAssertEqual(catalog.text("common.save", language: .english), "Save")
        XCTAssertEqual(catalog.text("common.save", language: .chinese), "保存")
    }

    func testMIMEDecodesChineseSubjectBase64AndAddresses() {
        let subject = "项目进度与确认"
        let encoded = "=?UTF-8?B?\(Data(subject.utf8).base64EncodedString())?="
        let body = Data("请确认本周计划。\r\n验证码：482913".utf8).base64EncodedString()
        let raw = """
        From: =?UTF-8?B?\(Data("张三".utf8).base64EncodedString())?= <zhang@example.com>\r
        To: Li Si <li@example.com>, other@example.com\r
        Subject: \(encoded)\r
        Date: Fri, 18 Dec 2026 08:30:00 +0000\r
        Message-ID: <message-1@example.com>\r
        Content-Type: text/plain; charset=utf-8\r
        Content-Transfer-Encoding: base64\r
        \r
        \(body)
        """
        let parsed = MimeParser.parse(Data(raw.utf8))
        XCTAssertEqual(parsed.subject, subject)
        XCTAssertEqual(parsed.from?.name, "张三")
        XCTAssertEqual(parsed.from?.address, "zhang@example.com")
        XCTAssertEqual(parsed.to.map(\.address), ["li@example.com", "other@example.com"])
        XCTAssertEqual(parsed.text, "请确认本周计划。\r\n验证码：482913")
        XCTAssertEqual(parsed.messageId, "message-1@example.com")
        XCTAssertEqual(parsed.dateMs, 1_797_582_600_000)
    }

    func testMIMEMultipartQuotedPrintableAndHTMLSanitizing() {
        let raw = """
        From: sender@example.com\r
        Subject: multipart\r
        MIME-Version: 1.0\r
        Content-Type: multipart/alternative; boundary="boundary-42"\r
        \r
        --boundary-42\r
        Content-Type: text/plain; charset=utf-8\r
        Content-Transfer-Encoding: quoted-printable\r
        \r
        Hello=20world=21\r
        --boundary-42\r
        Content-Type: text/html; charset=utf-8\r
        \r
        <html><body><p>Hello <b>world</b></p><script>alert(1)</script><img src="https://tracker.invalid/x" onerror="alert(2)"><img src="cid:inline"></body></html>\r
        --boundary-42--\r
        """
        let parsed = MimeParser.parse(Data(raw.utf8))
        XCTAssertEqual(parsed.text, "Hello world!")
        XCTAssertNotNil(parsed.html)

        let sanitized = MimeParser.sanitizeHTML(parsed.html ?? "")
        XCTAssertFalse(sanitized.lowercased().contains("<script"))
        XCTAssertFalse(sanitized.lowercased().contains("onerror"))
        XCTAssertFalse(sanitized.contains("https://tracker.invalid"))
        XCTAssertTrue(sanitized.contains("cid:inline"))
    }

    func testVerificationCodeExtractionRequiresContext() {
        XCTAssertEqual(MimeParser.extractVerificationCode("Your login code is 908172. It expires in 10 minutes."), "908172")
        XCTAssertEqual(MimeParser.extractVerificationCode("验证码：7731，请勿告诉他人"), "7731")
        XCTAssertNil(MimeParser.extractVerificationCode("Order 123456 has shipped."))
    }

    func testHTMLStripRemovesScriptsAndKeepsText() {
        let text = MimeParser.stripHTML("<p>Hello &amp; welcome</p><script>bad()</script><br>Next")
        XCTAssertEqual(text, "Hello & welcome\n\nNext")
        XCTAssertFalse(text.contains("bad"))
    }
}
