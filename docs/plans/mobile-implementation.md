# OpenMail 移动端产品与代码实施规格

[总计划](platform-roadmap.md) · [桌面对照表](desktop-parity.md)

> **实施状态（2027-01-01，随桌面端 `3.0.0` 更新）**：`apps/ios`（SwiftUI，iOS 17+）与 `apps/android`（Kotlin / Jetpack Compose，minSdk 26）工程已建立，首版 `1.0.0` 为源码预览。两端已实现账号与环境校验、IMAP/SMTP 强制 SSL/TLS 或 STARTTLS（拒绝 `.none` / `.plain`）、本地 SQLite 存储与系统凭据、邮件/板块/设置/阅读/写信界面、草稿发送状态保护、WebDAV 设备同步与 OMSYNC1 编解码。iOS 模拟器 22 项测试通过；Android `lintDebug testDebugUnitTest assembleDebug` 通过（5 项单元测试、lint 0 error）。两端均未签名、未上架应用商店，未做真机验证，也未与桌面端做真实 WebDAV 互通。下文保留原始实施规格作为对照。

## M0　定稿需求和范围

**首轮目标**　用户在 iPhone 或 Android 手机上单独添加邮箱，能在通勤断网时读旧信，在网络恢复后继续收发。需要 AI 的用户可自行接入模型，或从电脑同步已有判定。手机不依赖桌面进程在线，不要求用户另建 OpenMail 账号。

**建议架构**　iOS 使用 Swift、SwiftUI、Swift Concurrency，Android 使用 Kotlin、Jetpack Compose、Coroutines / Flow。两端分别做系统凭据、邮件传输、存储和界面，共享 JSON 契约、测试向量及行为用例。这样能利用现有契约和部分 Swift 测试，代价是两套协议适配需要持续对测。每个里程碑都交付双端相同用例，避免在一端完成后再推断另一端行为。

| 交付层次 | 范围 | 边界与确认点 |
| --- | --- | --- |
| M6 基础收发 | 22 个预设及自定义、应用专用密码、多账号、五个视图、正文、CID、已读、旗标、分组、完成与归档撤销、写信、回复、转发、联想、草稿恢复 | 服务端草稿按现有只读视图处理。本地未发送草稿独立保存。普通文件附件收发和云端草稿回写需要后续扩展当前桌面契约 |
| M7 智能整理 | 本地验证码、重要与待处理、分类、可选 AI 摘要和写作、设置中管理自定义板块 | 未接 AI 也能读写、复制验证码、看已同步的判定。AI 不自动发送邮件 |
| M8–M9 跨端内测 | WebDAV 与桌面互通、主题与双语、后台尽力刷新、本地通知、诊断与清除数据 | 首轮建议只开通 WebDAV。文件夹、libSQL、平板专用布局、OAuth、推送中继另列后续版本。保留桌面已有入口 |

M0 将 W4 表中的 D03–D13、D17–D18、D20 映射到手机任务。D01–D02 对应安装迁移，D14–D15 对应前后台与通知，D16 对应系统外观，D19 对应商店分发。记录最低系统版本候选、可用真机、目标市场、应用标识、签名与分发账号状态，区分可本地验证和必须真机验证的内容。首轮边界未确认项在 M0 解决，缺项带回工作量估算。

## M1　交互、状态、数据与验收设计

### 页面流程

手机采用“邮件 / 智能板块 / 设置”三个一级入口。写信从邮件列表或阅读页打开，返回保留列表位置。下表同时作为可点击原型的页面清单。每个流程要在 iOS 和 Android 分别走通正常、失败、返回及中断恢复路径。

| 页面 | 用户操作与下一步 | 失败、取消和持久化 |
| --- | --- | --- |
| 01 首次启动 | 无账号 → 添加邮箱 → 选预设或自定义 → 核对用户名、服务器、端口和加密 → 测收信 → 测发信 → 保存 → 收件箱 | 失败停在对应步骤，保留非敏感输入。密码只在当前操作内存中存留，退出清除。AI 配置可以跳过 |
| 02 邮件 | 顶部切换全部或单账号，中间按会话或发件人展示列表，筛选收件、未读、旗标、草稿、已发，下拉刷新 | 有缓存先读，首次无数据才显示骨架。点“1 个账号失败”查看邮箱、文件夹、原因和上次成功时间，只重试受影响账号 |
| 03 正文 | 打开正文 → 展开线程 → 复制验证码 / 标旗 / 完成 / 归档 / 回复。远图按设置加载 | 延迟响应与当前邮件身份不符则丢弃。区分内容为空、已失效和请求失败。可重试、退回、撤销，深链失效回对应列表 |
| 04 写信 | 选发件人 → 收件人和抄送 → 主题与正文 → 本地保存 → 单次提交。回复保留引用头 | 账号读取失败保留输入。退出可保留或丢弃。明确拒绝可重试，发送结果未知引导核对已发，禁止自动重发 |
| 05 智能板块 | 日常页只看分组、定位原信、完成、撤销和纠正。管理入口位于设置 → 智能板块 → 新建或编辑 → 生成 → 本地预览 → 应用 | 取消预览不更改正式规则。旧预览失效，单板块完成不改变其他板块。首次无邮件和刷新失败分别提示 |
| 06 设置 | 账号、联系人、分类与板块、AI、同步、通知和隐私、外观、关于。可测试 WebDAV、设置仅接收 AI 判定、移除账号 | 配置加载成功后开放写入。权限拒绝保留手动路径。移除明确说明仅清本机数据，并列出未发送草稿 |
| 07 通知与恢复 | 点击新信通知 → 校验邮箱与邮件身份 → 打开正文。回到前台先显示缓存，再拉取增量 | 默认隐藏内容、发件人和验证码。账号已删、身份已变时不打开其他邮件。拒绝通知不阻断收信 |

原型走查至少覆盖窄屏、深色、大字体、读屏、键盘遮挡、Android 返回和 iOS 返回手势。记录操作路径、截图、发现的问题及复测结果。为每页准备“首次读取、已确认空、缓存刷新、部分失败、完全失败、离线、恢复”中适用的状态，不能只交付正常页面。

### 共享契约和测试数据

以 [shared/settings.ts](../../apps/desktop/src/shared/settings.ts)、[shared/smart-boards.ts](../../apps/desktop/src/shared/smart-boards.ts) 和 [同步实现](../../apps/desktop/src/main/device-sync/snapshot.ts) 为行为来源。在 M1 先确定以下文件的字段与样例，M3 再接入生成和持续集成。共享结构不依赖 IPC，账号密码、API Key 和同步口令不得进入测试文件。

| 计划文件，位于 `packages/contracts/` | 数据与检查 |
| --- | --- |
| 现有 `providers.json`、`i18n/messages.json` | 生成 Swift 和 Kotlin 预设及双语资源。核对 22 个预设、分组、占位符、复数和平台专用文案 |
| 新增 `mail/schema.json` | 定义 MessageRef、AccountSetupPhase、MailSyncSnapshot、MailFetchRequest、SendOutcome 和可本地化错误码。保留字段可选性及毫秒时间戳 |
| 新增 `mail/fixtures/` | 使用合成 EML、IMAP 事件和 SMTP 回执，附预期解析、状态和出站消息头。至少含中英文编码、multipart、CID、空正文、跨账号同 UID、UIDVALIDITY 重置与断线 |
| 新增 `boards/cases.json`、`ai/cases.json` | 固定元数据、当前时间、时区、模型响应和预期判定。覆盖 OTP 过期、普通高优、误判纠正、分组、排序、限流、空 JSON 和关闭 AI |
| 现有 `sync/vectors.json` 加拟增 `sync/merge-cases.json` | 沿用 6 个加密向量。补同时间戳、删除、重复应用、无 Message-ID、错口令和下载失败后的重试。桌面与两部手机读取同一组预期结果 |

**数据模型提案**　每台设备单独建库。iOS 用 SQLite 持久层，Android 用 Room。模型字段兼容不要求物理表与桌面一模一样。每次变更提供从上一版本升级的测试。

| 表或存储 | 键和约束 |
| --- | --- |
| `accounts`、`secret_refs` | 本机账号 ID 对应邮箱、登录名、收发服务器、排序及密钥引用。iOS Keychain 存秘密，Android Keystore 托管加密密钥，密文留在私有目录。密钥不可用时拒绝保存并提示恢复 |
| `mailboxes`、`messages`、`inline_parts` | 文件夹按账号与服务器路径保存游标。邮件以账号、文件夹、UIDVALIDITY、UID 组成唯一键，内联资源再加 CID。按账号、文件夹、日期、UID 建分页索引。未读和旗标为查询视图 |
| `local_drafts`、`outbox`、`pending_actions` | 草稿 ID、修订号、提交 ID、发送状态。归档撤销记录操作 ID、完整邮件键和到期时间。服务器未确认的动作可追踪，不把完成动作等同于 IMAP 归档 |
| `contacts`、`categories`、`boards`、`board_actions` | 联想按账号隔离。板块规则有 revision，完成与忽略按板块和邮件独立记录。设置和缓存不混入密码 |
| `sync_records`、`sync_peers` | 每条记录保留原 updatedAt、deletedAt 和值，每个对端记录已成功应用的 ETag。跨设备判定只按跟桌面一致的 Message-ID 匹配，不能用本地 UID 替代 |

**异常状态样例**　A、B 同属第 7 轮手动收取。A 的 inbox 为 succeeded 且 received 为 2，B 的 inbox 为 failed 且 failure 为 credentials。列表显示 2 封新信并保留 B 的旧信。改密成功后发出 `{"accountIds":["B"],"retry":true}`。第 8 轮只请求 B，A 仍显示上次成功时间。即使第 7 轮的旧结果晚到，也不得覆盖第 8 轮的状态。用此样例验收两端仓库层、列表和通知去重。

**M1 通过条件**　需求范围、对照用例、两端可点击流程、字段样例、数据删除与备份清单和测试账号方案齐全。重点演示“A 邮箱收到新信、B 邮箱认证失败、只重试 B”的刷新流程、写信中断恢复、AI 关闭及错同步口令。原型验证只说明交互成立。

## M2　验证风险后再确定依赖

在临时验证目标中完成以下实验。每项留下依赖版本、许可证检查、复现命令、设备及结果。当前机器可见 Xcode、iOS 模拟器运行时和 Android SDK，尚未验证工程构建、签名及真机运行。

| 试验 | iOS 候选 | Android 候选 | 双端通过标准 |
| --- | --- | --- | --- |
| 邮件协议与 MIME | [SwiftNIO IMAP](https://github.com/apple/swift-nio-imap) 评估协议解析，配合 [NIOSSL](https://github.com/apple/swift-nio-ssl) 验证 TLS 升级。SMTP 另做适配 | 评估 [Eclipse Angus Mail](https://github.com/eclipse-ee4j/angus-mail) 的 IMAP、SMTP、MIME 与 Android 发布构建兼容性 | 两种 TLS 模式均完成验证、拉取与受控投递。无 STARTTLS 或证书不可信时中止，禁止降级。核对中文标题、CID、线程和取消后连接释放 |
| 存储与正文 | SQLite、Keychain、WKWebView | Room、Keystore、WebView | 冷启动恢复已读和草稿，锁屏时密钥不可读可恢复。清洗后禁脚本，拦截远图、外部导航和非授权本地访问。用请求日志证明默认无远图访问 |
| 跨设备 | 评估支持 scrypt 的库及 CryptoKit AES-GCM | 评估支持 scrypt 的库及平台 AES-GCM | 6 个向量逐一断言正确明文或正确错误类别。双方各写一个新快照，由桌面解密，再逆向验证。记录内存峰值 |
| 生命周期 | BGAppRefreshTask 调度、过期取消、前台补拉 | WorkManager 唯一任务、网络约束、进程重建 | 两部真机验证任务中断不推进错误游标，恢复不重复通知。记录延迟、耗电和失败次数，不能只点模拟器的强制触发按钮 |

**旧代码取舍**　用 `git ls-tree -r --name-only cba41c6 -- apps/apple` 查看历史。优先移植 `Tests/OpenMailAppleTests/` 中的 MIME、预设、AI 和 IMAP 用例，再审查 `MimeParser.swift`、`KeychainStore.swift` 及模拟服务。旧 `IMAPClient.startTLS()` 与 `SMTPSender.connect` 对 STARTTLS 抛错，`OpenMailAppleSync/Placeholder.swift` 没有实现。不要恢复整个旧工程、AppKit 窗口、桌面凭据迁移或原安装脚本。

若候选库不能通过 TLS、MIME 或发布包测试，先换适配层再重复同组实验。M2 结束要交付选型记录、最低支持版本、两套真机证据和修订工期。任何一端的收发、凭据或互通未通过，M3 仍为待开始。

## M3–M9　按代码提交拆分

建议 iOS 使用 `apps/ios/OpenMail.xcodeproj`、本地 Swift Package 和 Xcode 测试目标，Android 使用 `apps/android/` 下独立 Gradle Wrapper 与模块。下列工程、文件和接口均为拟新增项。

### M3　工程、生成器和接口

1. 扩展 `packages/contracts/tools/generate.mjs`，生成 `apps/ios/Packages/MailCore/Sources/Contracts/` 和 `apps/android/core/contracts/src/main/` 的预设、枚举和资源。根目录 `contracts:check` 检查三端生成漂移。桌面继续使用现有 TS 输出。
2. iOS 建 `OpenMailApp.swift`、`AppContainer.swift`、`Features/` 和 MailCore 下的 Domain、Storage、Transport。Android 建 `:app`、`:core:domain`、`:core:storage`、`:core:transport` 和 `:feature:mail`。先用内存仓库跑通首次启动和假数据列表。
3. 用以下接口隔离 UI 与网络。邮件列表观察本地库，单账号失败写入状态流，不能让整个刷新任务失败。UI 只持有公开模型。

```swift
struct MessageRef: Hashable, Codable, Sendable {
    let accountId: String
    let folder: String
    let uidValidity: Int64
    let uid: Int64
}

protocol MailRepository: Sendable {
    func observe(_ query: MailQuery) -> AsyncStream<[MailRow]>
    func syncState() -> AsyncStream<MailSyncSnapshot>
    func refresh(_ request: MailFetchRequest) async -> FetchSummary
    func body(_ ref: MessageRef) async throws -> MailBody
    func submit(draftId: String, revision: Int64) async throws -> SendOutcome
}
```

```kotlin
data class MessageRef(
    val accountId: String, val folder: String, val uidValidity: Long, val uid: Long
)

interface MailRepository {
    fun observe(query: MailQuery): Flow<List<MailRow>>
    val syncState: StateFlow<MailSyncSnapshot>
    suspend fun refresh(request: MailFetchRequest): FetchSummary
    suspend fun body(ref: MessageRef): MailBody
    suspend fun submit(draftId: String, revision: Long): SendOutcome
}
```

以上片段是接口草案，依赖类型和实现由后续任务补齐。另定义 `SecretStore`、`ImapSession`、`SmtpClient`、`AiClient` 和 `SnapshotTransport`。先实现测试替身，再接 M2 选定的库。验收为两端空项目可构建、两种语言可切换、同一组假数据呈现一致。

### 各工作包的实现与测试

下表斜线分隔同一任务的 iOS 与 Android 代码入口。每行单独实现、测试，再进入下一行。

| 任务 | 拟建入口 | 核心逻辑与合并条件 |
| --- | --- | --- |
| M4.1 本地库 | `MailDatabase.swift` / `MailDatabase.kt`、DAO | 事务迁移、索引、游标和级联清理。跨账号重复 UID 不覆盖，升级保留草稿，清除 A 后 B 仍可读 |
| M4.2 凭据和登录 | `KeychainStore.swift` / `KeystoreSecretStore.kt`，两端 `AddAccountUseCase` | 对照 `account-add.ts`，顺序为 incoming → outgoing → saving。安全存储写入后本地事务失败须清除孤立密钥，改密失败保留旧账号。跑 D03 |
| M5.1 收信 | `SyncCoordinator.swift` actor / `SyncCoordinator.kt` 协程与账号锁 | 同账号合并并发请求，不同账号独立执行。发现文件夹后按收件、已发、草稿拉取。每批消息和游标同事务提交，UIDVALIDITY 改变先废止旧动作再重建，跑 D04–D06 |
| M5.2 列表与正文 | `MailboxView.swift`、`ReaderView.swift` / `MailboxScreen.kt`、`ReaderScreen.kt` | 分页、同发件人分组、线程、缓存与过期提示、沙箱阅读、可复制验证码。切换账号取消旧请求。跑 D07、D11、D20 |
| M5.3 邮件操作 | `ActionQueue.swift` / `ActionQueue.kt` | 已读、旗标、完成、归档及撤销。执行前检查身份和目标状态。不可确认的移动先与服务器对账，失败单项恢复，跑 D08 |
| M6.1 写信 | `ComposeView.swift` / `ComposeScreen.kt`，两端 `DraftStore` | 联想、抄送、引用、纯文本与 HTML，编辑递增 revision，切后台立即落盘。恢复时不被晚到的账号列表覆盖，跑 D09、D18 |
| M6.2 发信 | `SubmitDraft.swift` / `SubmitDraft.kt` | 提交时锁定修订号，重复点击复用提交 ID。接受后标记 sent，明确拒绝保留草稿，回执丢失或提交中进程终止标记 unknown。重启不自动重投。两台手机均向受控邮箱投递并验证收件 |
| M7.1 AI | `AiGateway.swift` / `AiGateway.kt`，两端 `AnalysisQueue` | 三类协议、端点验证、用量、分类、摘要、重判、草拟和改写。关闭或只接收判定时停止相应后台任务，异常 JSON 有限重试。验证码过滤应用于入库、模型、手动和远端覆盖，跑 D10–D11 |
| M7.2 板块 | `BoardEngine.swift` / `BoardEngine.kt`，两端 `BoardSettings` | 对照 `shared/smart-boards.ts` 的 important、pending、verification 及自定义规则。按 revision 验证预览与应用，完成、抑制与撤销独立，跑 D12 |
| M8 互通 | `SnapshotCodec.swift` / `SnapshotCodec.kt`，两端 `SnapshotMerger`、`WebDavTransport` | 按下节测试 Mac、Windows、iOS、Android 四端读写、断线与冲突。首轮只验 D13 的 WebDAV 子集，文件夹及 libSQL 标为延期 |
| M9.1 后台与系统 | `RefreshScheduler.swift` / `MailSyncWorker.kt`，两端 `NotificationRouter` | 复用 M5 同步器，处理系统取消、通知去重、深链、权限拒绝、隐私隐藏、删除账号后撤销任务。真机观察跨夜和低电量恢复 |
| M9.2 内测 | iOS 测试目标与归档配置 / Android 仪器测试、Release 变体 | 完成升级、回退演练、无障碍、双语、日志脱敏、隐私披露和签名检查，分别生成可追溯的内测包。分发前记录版本、设备、已知限制和授权状态 |

### M8 互通细则

- 直接遵循 [OMSYNC1 规范](../../packages/contracts/sync/omsync1.md)和[固定向量](../../packages/contracts/sync/vectors.json)。新写入使用口令、gzip、scrypt、AES-256-GCM 和新随机盐及 IV。认证标签放在密文前。错误口令停止整轮写入，格式错误单独报告。下载遵守桌面 25 MiB 上限，解压另设资源限制。
- 只同步 `cat:` 分类、`ovl:` 下的分类 ID、AI 摘要、优先级和待回复，以及 `kv:` 下的 summaryLanguage、uncategorizedAction、allowUncategorized、uncategorizedCountMode。正文、账号凭据、草稿、板块定义与完成状态不进入 v1。AI 摘要可能含敏感内容，在开启同步时说明。
- 对照 `device-sync/webdav.ts`，默认 `OpenMail/devices/<deviceId>.omsync`。连接测试后列目录、下载变更、解密校验、按键合并、事务应用，最后只上传本机文件。按 updatedAt 取新值，同时间戳用桌面测试向量确定来源胜者，保留删除标记。同一 ETag 下载失败下轮必须重试。
- 验收时四端各当一次写入方，另三端核对结果。第二轮无变更不重传，离线修改后重连可收敛。检查 listenOnly 只约束后台 AI 分析，不把它实现成禁用所有同步写入。

### M9 后台与交付

前台首开、回前台与手动刷新是稳定入口。iOS 由系统决定后台刷新时机，任务过期需要停止并保留已提交进度，见 [Apple 后台策略](https://developer.apple.com/documentation/backgroundtasks/choosing-background-strategies-for-your-app)。Android 周期任务最短间隔为 15 分钟，执行时机受系统约束，见 [WorkManager 周期任务](https://developer.android.com/develop/background-work/background-tasks/persistent/getting-started/define-work)。两端显示最后成功时间，不向用户承诺桌面的 5 分钟轮询或实时推送。

**计划中的验证命令**　M3 创建下列 scheme、模块与任务后加入 CI。平台测试分别在 macOS 和 Android 构建环境执行。

```bash
npm run contracts:check
xcodebuild test -project apps/ios/OpenMail.xcodeproj -scheme OpenMail \
  -destination "platform=iOS Simulator,id=$IOS_SIMULATOR_UDID"
(cd apps/android && ./gradlew lintDebug testDebugUnitTest assembleDebug)
(cd apps/android && ./gradlew :app:connectedDebugAndroidTest)
```

**最终放行**　两端分别记录最低支持和当前目标系统的测试结果，至少一部 iPhone 和一部 Android 真机完成真实收发、账号部分失败、弱网、杀进程、重启、锁屏、跨夜、通知、凭据恢复与四端互通。两端 P0/P1 清零后，分别归档构建号、提交、签名、安装验证、测试覆盖与未支持功能。内测包生成、实际安装、提交审核和商店上线分别记录。
