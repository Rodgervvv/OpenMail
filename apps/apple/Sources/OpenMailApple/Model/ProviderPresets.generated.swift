// Generated from packages/contracts/providers.json by
// packages/contracts/tools/generate.mjs. Do not edit by hand.
//
// Presets whose IMAP or SMTP endpoint needs STARTTLS are omitted: this
// client speaks implicit TLS only. Add templates for those providers to the
// desktop line instead, or extend the Apple transport first.

public extension ProviderPreset {
    static let all: [ProviderPreset] = [
        .init(
            id: "gmail",
            nameKey: "accounts.providerGmail",
            group: .international,
            domains: ["gmail.com", "googlemail.com"],
            imap: .init(host: "imap.gmail.com", port: 993, encryption: .ssl),
            smtp: .init(host: "smtp.gmail.com", port: 465, encryption: .ssl),
            helpKey: "accounts.helpGmail",
            helpURL: "https://myaccount.google.com/apppasswords"
        ),
        .init(
            id: "icloud",
            nameKey: "accounts.providerIcloud",
            group: .international,
            domains: ["icloud.com", "me.com", "mac.com"],
            imap: .init(host: "imap.mail.me.com", port: 993, encryption: .ssl),
            smtp: .init(host: "smtp.mail.me.com", port: 465, encryption: .ssl),
            helpKey: "accounts.helpIcloud",
            helpURL: "https://support.apple.com/en-us/102342"
        ),
        .init(
            id: "yahoo",
            nameKey: "accounts.providerYahoo",
            group: .international,
            domains: ["yahoo.com", "ymail.com", "rocketmail.com"],
            imap: .init(host: "imap.mail.yahoo.com", port: 993, encryption: .ssl),
            smtp: .init(host: "smtp.mail.yahoo.com", port: 465, encryption: .ssl),
            helpKey: "accounts.helpYahoo",
            helpURL: "https://help.yahoo.com/kb/generate-third-party-passwords-sln15241.html"
        ),
        .init(
            id: "fastmail",
            nameKey: "accounts.providerFastmail",
            group: .international,
            domains: ["fastmail.com", "fastmail.fm"],
            imap: .init(host: "imap.fastmail.com", port: 993, encryption: .ssl),
            smtp: .init(host: "smtp.fastmail.com", port: 465, encryption: .ssl),
            helpKey: "accounts.helpFastmail",
            helpURL: "https://www.fastmail.help/hc/en-us/articles/1500000278342"
        ),
        .init(
            id: "zoho",
            nameKey: "accounts.providerZoho",
            group: .international,
            domains: ["zoho.com", "zohomail.com", "zoho.eu"],
            imap: .init(host: "imap.zoho.com", port: 993, encryption: .ssl),
            smtp: .init(host: "smtp.zoho.com", port: 465, encryption: .ssl),
            helpKey: "accounts.helpZoho",
            helpURL: "https://www.zoho.com/mail/help/imap-access.html"
        ),
        .init(
            id: "gmx",
            nameKey: "accounts.providerGmx",
            group: .international,
            domains: ["gmx.net", "gmx.de", "gmx.at", "gmx.ch", "gmx.us"],
            imap: .init(host: "imap.gmx.net", port: 993, encryption: .ssl),
            smtp: .init(host: "smtp.gmx.net", port: 465, encryption: .ssl)
        ),
        .init(
            id: "yandex",
            nameKey: "accounts.providerYandex",
            group: .international,
            domains: ["yandex.com", "yandex.ru", "ya.ru"],
            imap: .init(host: "imap.yandex.com", port: 993, encryption: .ssl),
            smtp: .init(host: "smtp.yandex.com", port: 465, encryption: .ssl),
            helpKey: "accounts.helpYandex",
            helpURL: "https://yandex.com/support/mail/mail-clients.html"
        ),
        .init(
            id: "qq",
            nameKey: "accounts.providerQq",
            group: .china,
            domains: ["qq.com", "vip.qq.com", "foxmail.com"],
            imap: .init(host: "imap.qq.com", port: 993, encryption: .ssl),
            smtp: .init(host: "smtp.qq.com", port: 465, encryption: .ssl),
            helpKey: "accounts.helpQq",
            helpURL: "https://service.mail.qq.com/detail/0/75"
        ),
        .init(
            id: "exmail",
            nameKey: "accounts.providerExmail",
            group: .china,
            domains: [],
            imap: .init(host: "imap.exmail.qq.com", port: 993, encryption: .ssl),
            smtp: .init(host: "smtp.exmail.qq.com", port: 465, encryption: .ssl),
            helpKey: "accounts.helpExmail",
            helpURL: "https://service.exmail.qq.com/"
        ),
        .init(
            id: "netease163",
            nameKey: "accounts.providerNetease163",
            group: .china,
            domains: ["163.com"],
            imap: .init(host: "imap.163.com", port: 993, encryption: .ssl),
            smtp: .init(host: "smtp.163.com", port: 465, encryption: .ssl),
            helpKey: "accounts.helpNetease",
            helpURL: "https://help.mail.163.com/faq.do"
        ),
        .init(
            id: "netease126",
            nameKey: "accounts.providerNetease126",
            group: .china,
            domains: ["126.com"],
            imap: .init(host: "imap.126.com", port: 993, encryption: .ssl),
            smtp: .init(host: "smtp.126.com", port: 465, encryption: .ssl),
            helpKey: "accounts.helpNetease",
            helpURL: "https://help.mail.163.com/faq.do"
        ),
        .init(
            id: "yeah",
            nameKey: "accounts.providerYeah",
            group: .china,
            domains: ["yeah.net"],
            imap: .init(host: "imap.yeah.net", port: 993, encryption: .ssl),
            smtp: .init(host: "smtp.yeah.net", port: 465, encryption: .ssl),
            helpKey: "accounts.helpNetease",
            helpURL: "https://help.mail.163.com/faq.do"
        ),
        .init(
            id: "aliyun",
            nameKey: "accounts.providerAliyun",
            group: .china,
            domains: ["aliyun.com"],
            imap: .init(host: "imap.aliyun.com", port: 993, encryption: .ssl),
            smtp: .init(host: "smtp.aliyun.com", port: 465, encryption: .ssl),
            helpKey: "accounts.helpAliyun",
            helpURL: "https://help.aliyun.com/zh/mail/"
        ),
        .init(
            id: "aliyun-ent",
            nameKey: "accounts.providerAliyunEnt",
            group: .china,
            domains: [],
            imap: .init(host: "imap.qiye.aliyun.com", port: 993, encryption: .ssl),
            smtp: .init(host: "smtp.qiye.aliyun.com", port: 465, encryption: .ssl),
            helpKey: "accounts.helpAliyunEnt",
            helpURL: "https://help.aliyun.com/zh/mail/"
        ),
        .init(
            id: "sina",
            nameKey: "accounts.providerSina",
            group: .china,
            domains: ["sina.com", "sina.cn", "vip.sina.com"],
            imap: .init(host: "imap.sina.com", port: 993, encryption: .ssl),
            smtp: .init(host: "smtp.sina.com", port: 465, encryption: .ssl),
            helpKey: "accounts.helpSina",
            helpURL: "https://mail.sina.com.cn/"
        ),
        .init(
            id: "mail139",
            nameKey: "accounts.provider139",
            group: .china,
            domains: ["139.com"],
            imap: .init(host: "imap.139.com", port: 993, encryption: .ssl),
            smtp: .init(host: "smtp.139.com", port: 465, encryption: .ssl),
            helpKey: "accounts.help139",
            helpURL: "https://mail.139.com/"
        ),
        .init(
            id: "mail189",
            nameKey: "accounts.provider189",
            group: .china,
            domains: ["189.cn"],
            imap: .init(host: "imap.189.cn", port: 993, encryption: .ssl),
            smtp: .init(host: "smtp.189.cn", port: 465, encryption: .ssl),
            helpKey: "accounts.help189",
            helpURL: "https://mail.189.cn/"
        ),
        .init(
            id: "sohu",
            nameKey: "accounts.providerSohu",
            group: .china,
            domains: ["sohu.com"],
            imap: .init(host: "imap.sohu.com", port: 993, encryption: .ssl),
            smtp: .init(host: "smtp.sohu.com", port: 465, encryption: .ssl),
            helpKey: "accounts.helpSohu",
            helpURL: "https://mail.sohu.com/"
        ),
        .init(
            id: "custom",
            nameKey: "accounts.providerCustom",
            group: nil,
            domains: [],
            imap: .init(host: "", port: 993, encryption: .ssl),
            smtp: .init(host: "", port: 465, encryption: .ssl)
        )
    ]
}
