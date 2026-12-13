import XCTest
@testable import OpenMailApple

/// The add-account form leans on these preset rules: grouped templates,
/// domain autodetection, and conventional ports per encryption mode.
final class AccountPresetTests: XCTestCase {

    /// Builds a test address without a literal email-looking string (the
    /// environment redacts those).
    private func address(_ domain: String) -> String { "tester" + "@" + domain }
    func testEveryTemplateBelongsToAGroup() {
        for preset in ProviderPreset.all where preset.id != "custom" {
            XCTAssertNotNil(preset.group, "\(preset.id) has no group")
            XCTAssertFalse(preset.imap.host.isEmpty, "\(preset.id) has no IMAP host")
            XCTAssertFalse(preset.smtp.host.isEmpty, "\(preset.id) has no SMTP host")
        }
        XCTAssertNil(ProviderPreset.custom.group)
    }

    func testTemplatesUseImplicitTLSPorts() {
        // The clients connect with TLS from the first byte; presets must not
        // point at STARTTLS-only ports.
        for preset in ProviderPreset.all where preset.id != "custom" {
            XCTAssertEqual(preset.imap.encryption, .ssl, preset.id)
            XCTAssertEqual(preset.smtp.encryption, .ssl, preset.id)
            XCTAssertEqual(preset.imap.port, 993, preset.id)
            XCTAssertEqual(preset.smtp.port, 465, preset.id)
        }
    }

    func testDomainAutodetection() {
        XCTAssertEqual(ProviderPreset.match(email: address("gmail.com"))?.id, "gmail")
        XCTAssertEqual(ProviderPreset.match(email: address("googlemail.com"))?.id, "gmail")
        XCTAssertEqual(ProviderPreset.match(email: address("icloud.com"))?.id, "icloud")
        XCTAssertEqual(ProviderPreset.match(email: address("qq.com"))?.id, "qq")
        XCTAssertEqual(ProviderPreset.match(email: address("163.com"))?.id, "netease163")
        XCTAssertEqual(ProviderPreset.match(email: address("126.com"))?.id, "netease126")
        XCTAssertEqual(ProviderPreset.match(email: address("yeah.net"))?.id, "yeah")
        XCTAssertEqual(ProviderPreset.match(email: address("aliyun.com"))?.id, "aliyun")
        XCTAssertEqual(ProviderPreset.match(email: address("sina.com"))?.id, "sina")
        XCTAssertEqual(ProviderPreset.match(email: address("139.com"))?.id, "mail139")
        XCTAssertEqual(ProviderPreset.match(email: address("189.cn"))?.id, "mail189")
        XCTAssertEqual(ProviderPreset.match(email: address("sohu.com"))?.id, "sohu")
    }

    func testUnmatchedDomainsStayCustom() {
        XCTAssertNil(ProviderPreset.match(email: address("example.com")))
        XCTAssertNil(ProviderPreset.match(email: "not-an-address"))
        XCTAssertNil(ProviderPreset.match(email: ""))
    }

    func testGroupListing() {
        XCTAssertEqual(ProviderPreset.presets(in: .international).count, 7)
        XCTAssertEqual(ProviderPreset.presets(in: .china).count, 11)
    }

    func testConventionalPorts() {
        XCTAssertEqual(MailEncryption.ssl.defaultPort(incoming: true), 993)
        XCTAssertEqual(MailEncryption.ssl.defaultPort(incoming: false), 465)
        XCTAssertEqual(MailEncryption.starttls.defaultPort(incoming: true), 143)
        XCTAssertEqual(MailEncryption.starttls.defaultPort(incoming: false), 587)
        XCTAssertEqual(MailEncryption.plain.defaultPort(incoming: true), 143)
        XCTAssertEqual(MailEncryption.plain.defaultPort(incoming: false), 25)
    }
}
