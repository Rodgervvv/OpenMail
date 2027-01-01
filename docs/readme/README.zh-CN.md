<div align="right">

<a href="../../README.md">English</a> · <strong>简体中文</strong>

</div>

<div align="center">

<img src="../assets/readme/icon-128.png" width="96" height="96" alt="OpenMail 应用图标">

<h1>OpenMail</h1>

<p><strong>一个按你的规则整理的收件箱。</strong></p>

<p>OpenMail 是一款面向 macOS 与 Windows 的开源桌面邮件客户端。连接已有的 IMAP<br />
邮箱，按需接入自己的 AI 模型，分类规则由你定义。</p>

<p><a href="https://github.com/Rodgervvv/OpenMail/releases/latest"><img src="https://img.shields.io/github/v/release/Rodgervvv/OpenMail?style=flat-square&amp;label=release" alt="最新版本" /></a> <a href="https://github.com/Rodgervvv/OpenMail/actions/workflows/ci.yml"><img src="https://img.shields.io/github/actions/workflow/status/Rodgervvv/OpenMail/ci.yml?branch=main&amp;style=flat-square&amp;label=CI" alt="CI" /></a> <a href="../../LICENSE"><img src="https://img.shields.io/badge/license-MIT-2f6feb?style=flat-square" alt="MIT 许可" /></a> <a href="#一览"><img src="https://img.shields.io/badge/platform-macOS%20%7C%20Windows-2f6feb?style=flat-square" alt="macOS 与 Windows" /></a></p>

<p>
  <a href="https://github.com/Rodgervvv/OpenMail/releases/latest"><img src="https://img.shields.io/badge/Download-2f6feb?style=for-the-badge&amp;logo=github&amp;logoColor=white" alt="下载 OpenMail"></a>
  <a href="https://openmail.rodger.top/"><img src="https://img.shields.io/badge/Website-2f6feb?style=for-the-badge&amp;logo=safari&amp;logoColor=white" alt="OpenMail 官网"></a>
  <a href="https://github.com/Rodgervvv/OpenMail"><img src="https://img.shields.io/badge/Source-2f6feb?style=for-the-badge&amp;logo=github&amp;logoColor=white" alt="OpenMail 源码"></a>
</p>

</div>

<div align="center">

<img src="../assets/readme/hero-zh-CN.png" width="860" alt="从 OpenMail 桌面应用截取的日间模式界面，使用虚构示例邮件">
<p><sub>从 OpenMail 桌面应用实际截取的日间模式界面，使用虚构示例邮件；画面中的账号与邮件均非真实数据。</sub></p>

</div>

## 为什么选择 OpenMail

很多收件箱要求你把邮件交给托管服务、绑定某个固定的 AI 厂商，或者接受一套看不见的排序规则。OpenMail 的选择更克制：直接用 IMAP 连接你已有的邮箱，把邮件缓存在本地，再让你选定的 AI 模型按照你写的规则整理来信。

- **分类规则由文字定义。** 每个分类只需要一个名称和一段自然语言说明。OpenMail 会让模型判断每封新邮件属于哪个分类、优先级如何、是否需要回复。
- **验证码不进入「重要」。** 登录验证码与真正需要处理的邮件分开归类，不占用重要位置。
- **智能板块由你配置。** 在独立设置页启用重要、待处理或验证码板块。用一段描述让 AI 生成分组、筛选和排序规则，先查看完整预览，再决定是否应用到邮箱。
- **让 Agent 按你的授权接入。** 可选的 MCP 服务让 Claude Code、Codex、Cursor 或你自己的脚本，只在你明确授权的邮箱范围内读信、整理和执行操作。它只监听本机回环地址，为每个客户端单独签发令牌，对敏感读取和动作请求确认，并为修改保留撤销记录。详见 [MCP 服务使用指南](../mcp-service.md)。
- **模型由你选择。** 支持 Anthropic、Google，以及兼容 OpenAI 的接口。协议、Base URL、模型和密钥都由你配置；只有真实调用测试通过后才会保存密钥。
- **默认本地优先。** 邮件缓存在 SQLite 中，账户密码和 AI 密钥通过系统的 `safeStorage` 加密保存。可选的跨设备同步只共享分类、AI 判定和少量偏好，不同步邮件本身。

不需要 OAuth 应用，也没有由本项目托管的邮箱服务。AI 功能完全可选。

### 一览

| | |
| --- | --- |
| **平台** | macOS Apple Silicon / Intel · Windows x64 / ARM64 |
| **邮件** | IMAP + SMTP · 22 个服务商预设，也可自定义服务器 |
| **AI** | 可选 · Anthropic、Google、OpenAI-compatible |
| **Agent** | 可选 MCP 服务 · Streamable HTTP 或 stdio 桥接 · 仅本机回环 · 逐客户端授权与审批 |
| **存储** | 本地 SQLite 缓存 · 系统加密凭据 |
| **同步** | 可选 · 文件夹、Git、WebDAV 或旧版 libSQL · 邮件正文和密钥不参与同步 |
| **状态** | Electron 桌面端为已发布客户端；iOS 与 Android `1.0.0` 为仓库内源码预览（尚未上架应用商店） |
| **许可** | MIT |

## 获取 OpenMail

前往 [GitHub Releases](https://github.com/Rodgervvv/OpenMail/releases/latest)
下载最新正式版，按平台选择安装包：

| 平台 | 文件 | 说明 |
| --- | --- | --- |
| macOS · Apple Silicon | `OpenMail-<version>-mac-arm64.dmg` | M 系列 Mac |
| macOS · Intel | `OpenMail-<version>-mac-x64.dmg` | Intel Mac |
| Windows · x64 + ARM64 | `OpenMail-<version>-win-setup.exe` | 同一个安装包，自动匹配架构 |

macOS 的 `.zip` 文件供自动更新使用；首次安装请选择 `.dmg`。Windows 安装包会在安装时选择 x64 或 ARM64 版本。

GitHub Releases 最新正式版为 `v3.0.0`，提供 macOS Apple Silicon、macOS Intel 与 Windows（x64 + ARM64）安装包；改动与验证范围见 [`v3.0.0` 发布说明](../releases/v3.0.0.md)。

### 首次启动说明

以下说明对应当前的 `v3.0.0` 安装包；下载其他版本时，以该版本的 Release notes 为准。

- **macOS：** `v3.0.0` 构建为 ad-hoc 签名、未公证。如果首次启动被系统拦截，请在 Finder 中右键应用并选择**打开**，或运行：

  ```bash
  xattr -dr com.apple.quarantine /Applications/OpenMail.app
  ```

- **Windows：** `v3.0.0` 安装包未签名。遇到 SmartScreen 提示时，请先对照[发布页](https://github.com/Rodgervvv/OpenMail/releases/tag/v3.0.0)核实下载来源和文件的 SHA-256。
- **更新：** 打包版本会检查 GitHub Releases。能否在应用内直接安装取决于构建的签名状态；请按对应版本的 Release notes 操作。

## 开始使用

1. **添加邮箱。** 打开**设置 → 账户 → 添加账户**，选择服务商预设或填写自定义 IMAP 服务器，并使用应用专用密码。OpenMail 会在保存前测试 IMAP 和 SMTP。
2. **按需接入 AI。** 在**设置 → AI API 接入**中选择协议、填写 Base URL 和模型，再输入密钥。只有真实调用测试通过后，密钥才会保存。
3. **定义分类。** 在**设置 → 分类**中为每个分类填写名称和自然语言指令，并设置邮件匹配后的操作。验证码邮件与「重要」分开处理。
4. **配置智能板块。** 在**设置 → 智能板块**中分别启用需要的板块，输入描述并选择**生成并预览**。预览使用本机收件箱缓存；只有选择**应用板块**后，新规则才会影响正式列表。
5. **只同步判定，不同步邮件。** 在**设置 → 同步 → 跨设备同步**中按需配置文件夹、Git、WebDAV 或旧版 libSQL。文件夹、WebDAV 和 Git 同步需要口令；共享的是分类、AI 判定和偏好。
6. **按需接入自己的 AI Agent。** 在**设置 → MCP 服务**中开启仅本机回环的服务，添加客户端，并把生成的提示词复制到 Claude Code、Codex、Cursor 或其他 MCP 客户端。客户端需要先在 OpenMail 中核对批准才能读信；敏感读取与动作会停在**待确认**中。详见 [MCP 服务使用指南](../mcp-service.md)。

## 隐私与边界

- 邮件通过 IMAP 收取、通过 SMTP 发送。SQLite 缓存是本地工作数据，不是邮箱的完整备份。
- 账户密码和 AI 密钥通过 Electron `safeStorage` 加密；渲染进程只拿到类型化 API，不会拿到解密后的凭据。
- 开启 AI 后，任务输入（可能包含邮件主题和正文）会发送到你配置的接口。关闭 AI 时，OpenMail 不会发起 AI 请求。
- 生成智能板块规则时，OpenMail 会向你配置的模型发送板块描述、账号显示名和分类名。完整预览在本地缓存上生成。
- 跨设备同步只包含分类、AI 判定和少量偏好；邮件正文、账户密码和 AI 密钥不在同步数据中。
- 允许加载邮件中的远端图片时，图片服务器可能收到网络请求。

### 安全

只有最新发布的 Electron 版本针对 macOS 与 Windows 获得安全修复。本 README 不声称零网络请求或零遥测。

**请不要为安全问题创建公开 Issue。** 请通过 GitHub 的
[Security Advisories](https://github.com/Rodgervvv/OpenMail/security/advisories/new)
表单私下报告；如果该表单不可用，请发送邮件到
[`apps/desktop/package.json`](../../apps/desktop/package.json) 中的维护者地址。请说明应用版本、操作系统、影响，以及复现步骤或概念验证。通常我们会在几天内确认收到，随后给出带有修复时间线的评估。请在公开披露前留出合理的修复时间。

最需要关注的报告包括：凭据或 API 密钥泄露、IMAP/SMTP 处理缺陷导致邮件泄露或注入、构造邮件内容引发任意代码执行，以及更新通道缺陷。要求攻击者已经控制设备的漏洞不在范围内。

## 开发与参与

OpenMail 使用 Node.js 20.19+（20.x 系列）或 Node.js 22.12+。本地 macOS 构建和通讯录原生模块需要 Xcode Command Line Tools。根目录的 `package.json` 只负责转发命令，没有根安装步骤。

大于拼写修正或单文件修复的改动，请先创建 Issue。每个 Pull Request 只处理一个逻辑变更，并说明改动、原因与验证方式。不要提交凭据、`.signing/` 内容、私人邮件内容或调试残留。参与贡献即表示同意以 MIT 许可发布你的改动。

**桌面端开发**

```bash
npm --prefix apps/desktop ci
npm run dev
```

桌面端的 `postinstall` 会为 Electron 重建原生依赖。TypeScript 与 JavaScript 使用 Biome，不引入 ESLint 或 Prettier。邮箱使用 IMAP 应用专用密码，不使用 OAuth。AI 服务商、模型与密钥属于用户设置，存储凭据必须使用 Electron `safeStorage`。

**完整检查**

```bash
npm run contracts:check
npm --prefix apps/desktop run lint
npm run typecheck
npm --prefix apps/desktop run check:sync
npm --prefix apps/desktop run check:device-sync
npm --prefix apps/desktop run check:mail-protocol
npm --prefix apps/desktop run check:mail-ai
npm --prefix apps/desktop run check:updater
npm --prefix apps/desktop run check:release
npm --prefix apps/desktop run check:mcp
npm --prefix apps/desktop run check:mcp:ui
npm run build
```

在装有完整 Electron 依赖的 macOS 上，运行
`npm --prefix apps/desktop run agent:smoke` 可验证独立配置目录、SQLite、preload bridge 与退出流程。常规 CI 不会真正启动桌面应用，安装包仍需在对应平台单独测试。

**移动端预览**

`apps/ios` 是 SwiftUI 编写的 iOS 17+ 应用，`apps/ios/project.yml` 是 XcodeGen 的源配置。可用 Xcode 构建并运行测试，或执行 `xcodebuild -project apps/ios/OpenMail.xcodeproj -scheme OpenMail -destination 'generic/platform=iOS Simulator' build-for-testing`，再对已安装的模拟器运行 `test-without-building`。`apps/android` 使用 Kotlin / Jetpack Compose（minSdk 26），在 `apps/android` 下运行 `./gradlew lintDebug testDebugUnitTest assembleDebug`。两端均为 `1.0.0` 源码预览：iOS 应用未签名，两端均未上架应用商店。

根目录不是 npm workspace，每个应用使用各自的 lockfile 安装。共享 UI 文案位于
[`packages/contracts/i18n/messages.json`](../../packages/contracts/i18n/messages.json)，
服务商预设位于
[`packages/contracts/providers.json`](../../packages/contracts/providers.json)，
跨设备同步格式位于
[`packages/contracts/sync/omsync1.md`](../../packages/contracts/sync/omsync1.md)。
修改共享契约后，运行 `npm run contracts:generate` 与 `npm run contracts:check`，
并将重新生成的 Electron 文件与源文件一起提交。`OMSYNC1` 版本 1 的信封格式必须保持字节兼容。

`npm run dist` 在本地构建 macOS 与 Windows 产物，不会发布；在 Windows 主机上还会检查
Windows 安装包、应用 EXE、DLL 和原生模块的 Authenticode 签名。Windows 发布构建必须配置代码签名证书。
签名与真机验收待办见[安装器计划](../plans/windows-installer.md)。`dist:mac` 与 `dist:win`
用于选择平台；打包变更仍需在目标系统上测试。

**官网**

公开地址（唯一产品发布站点）：<https://openmail.rodger.top/>
英文版官网：<https://openmail.rodger.top/en/>

```bash
npm --prefix apps/site ci
npm run site:dev
NEXT_TELEMETRY_DISABLED=1 npm run site:build
./apps/site/deploy.sh
```

`apps/site` 导出为静态文件。浏览器会读取 GitHub 最新的公开 Release，并自动
更新页面显示的所有版本号；如果请求失败，页面会显示本地化的「最新版」，不会
回退到过期版本。`deploy.sh` 构建根路径版本，并在个人服务器上原子切换
`/opt/openmail/current`。GitHub Pages 不再作为发布目标。

**仓库结构**

| 路径 | 内容 |
| --- | --- |
| [`apps/desktop/`](../../apps/desktop/) | Electron + React 桌面客户端 |
| [`apps/ios/`](../../apps/ios/) | SwiftUI iOS 预览应用与测试 |
| [`apps/android/`](../../apps/android/) | Kotlin / Jetpack Compose Android 预览应用与测试 |
| [`apps/site/`](../../apps/site/) | 仅在 openmail.rodger.top 提供服务的 Next.js 产品发布站 |
| [`packages/contracts/`](../../packages/contracts/) | 文案、服务商预设和同步格式的源头 |

## 社区

- [Issues](https://github.com/Rodgervvv/OpenMail/issues) — 缺陷报告和聚焦的功能建议。
- [Discussions](https://github.com/Rodgervvv/OpenMail/discussions) — 使用问题与开放式讨论。

参与者应尊重彼此，不论经验、背景、身份或语言。请评论代码和想法，而不是攻击个人；保持讨论切题；不要公开他人的私人信息或凭据。骚扰、人身攻击和持续扰乱讨论均不可接受。维护者可以编辑或删除评论、关闭讨论并封禁违规账户；报告可发送至
[`apps/desktop/package.json`](../../apps/desktop/package.json) 中的维护者地址，或使用 GitHub 的私下报告工具。

如果 OpenMail 对你有帮助，欢迎点一个 Star，让更多人发现它。

## 许可

OpenMail 以 [MIT License](../../LICENSE) 发布，基于 Nicolás López 的 mail-samurai 衍生；原始版权声明保留在 [`LICENSE`](../../LICENSE) 中。
