<div align="right">

<a href="README.md">English</a> · <strong>简体中文</strong>

</div>

<div align="center">

<img src="docs/assets/readme/icon-128.png" width="96" height="96" alt="OpenMail 应用图标">

<h1>OpenMail</h1>

<p><strong>一个按你的规则整理的收件箱。</strong></p>

<p>OpenMail 是一款面向 macOS 与 Windows 的开源桌面邮件客户端。连接已有的 IMAP<br />
邮箱，按需接入自己的 AI 模型，分类规则由你定义。</p>

<p><a href="https://github.com/Rodgervvv/OpenMail/releases/latest"><img src="https://img.shields.io/github/v/release/Rodgervvv/OpenMail?style=flat-square&amp;label=release" alt="最新版本" /></a> <a href="https://github.com/Rodgervvv/OpenMail/actions/workflows/ci.yml"><img src="https://img.shields.io/github/actions/workflow/status/Rodgervvv/OpenMail/ci.yml?branch=main&amp;style=flat-square&amp;label=CI" alt="CI" /></a> <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-2f6feb?style=flat-square" alt="MIT 许可" /></a> <a href="#一览"><img src="https://img.shields.io/badge/platform-macOS%20%7C%20Windows-2f6feb?style=flat-square" alt="macOS 与 Windows" /></a></p>

<p>
  <a href="https://github.com/Rodgervvv/OpenMail/releases/latest"><img src="https://img.shields.io/badge/Download-2f6feb?style=for-the-badge&amp;logo=github&amp;logoColor=white" alt="下载 OpenMail"></a>
  <a href="https://rodgervvv.github.io/OpenMail/"><img src="https://img.shields.io/badge/Website-2f6feb?style=for-the-badge&amp;logo=safari&amp;logoColor=white" alt="OpenMail 官网"></a>
  <a href="https://github.com/Rodgervvv/OpenMail"><img src="https://img.shields.io/badge/Source-2f6feb?style=for-the-badge&amp;logo=github&amp;logoColor=white" alt="OpenMail 源码"></a>
</p>

</div>

<div align="center">

<img src="docs/assets/readme/hero-zh-CN.png" width="860" alt="OpenMail 界面示意图，使用虚构示例邮件">
<p><sub>界面示意图，使用虚构示例邮件；画面中的账号与邮件均非真实数据。</sub></p>

</div>

## 为什么选择 OpenMail

很多收件箱要求你把邮件交给托管服务、绑定某个固定的 AI 厂商，或者接受一套看不见的排序规则。OpenMail 的选择更克制：直接用 IMAP 连接你已有的邮箱，把邮件缓存在本地，再让你选定的 AI 模型按照你写的规则整理来信。

- **分类规则由文字定义。** 每个分类只需要一个名称和一段自然语言说明。OpenMail 会让模型判断每封新邮件属于哪个分类、优先级如何、是否需要回复。
- **验证码不进入「重要」。** 登录验证码与真正需要处理的邮件分开归类，不占用重要位置。
- **模型由你选择。** 支持 Anthropic、Google，以及兼容 OpenAI 的接口。协议、Base URL、模型和密钥都由你配置；只有真实调用测试通过后才会保存密钥。
- **默认本地优先。** 邮件缓存在 SQLite 中，账户密码和 AI 密钥通过系统的 `safeStorage` 加密保存。可选的跨设备同步只共享分类、AI 判定和少量偏好，不同步邮件本身。

不需要 OAuth 应用，也没有由本项目托管的邮箱服务。AI 功能完全可选。

### 一览

| | |
| --- | --- |
| **平台** | macOS Apple Silicon / Intel · Windows x64 / ARM64 |
| **邮件** | IMAP + SMTP · 22 个服务商预设，也可自定义服务器 |
| **AI** | 可选 · Anthropic、Google、OpenAI-compatible |
| **存储** | 本地 SQLite 缓存 · 系统加密凭据 |
| **同步** | 可选 · 文件夹、WebDAV 或 libSQL · 邮件正文和密钥不参与同步 |
| **状态** | Electron 是唯一发布的桌面客户端 |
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

### 首次启动说明

以下说明对应当前的 `v2.0.0` 安装包；下载其他版本时，以该版本的 Release notes 为准。

- **macOS：** 当前构建为 ad-hoc 签名、未公证。如果首次启动被系统拦截，请在 Finder 中右键应用并选择**打开**，或运行：

  ```bash
  xattr -dr com.apple.quarantine /Applications/OpenMail.app
  ```

- **Windows：** 当前安装包未做 Authenticode 签名。如果出现 SmartScreen 提示，请选择**更多信息** → **仍要运行**。
- **更新：** 打包版本会检查 GitHub Releases。能否在应用内直接安装取决于构建的签名状态；请按对应版本的 Release notes 操作。

## 开始使用

1. **添加邮箱。** 打开**设置 → 账户 → 添加账户**，选择服务商预设或填写自定义 IMAP 服务器，并使用应用专用密码。OpenMail 会在保存前测试 IMAP 和 SMTP。
2. **按需接入 AI。** 在**设置 → AI API 接入**中选择协议、填写 Base URL 和模型，再输入密钥。只有真实调用测试通过后，密钥才会保存。
3. **定义分类。** 在**设置 → 分类**中为每个分类填写名称和自然语言指令，并设置邮件匹配后的操作。验证码邮件与「重要」分开处理。
4. **只同步判定，不同步邮件。** 在**设置 → 同步 → 跨设备同步**中按需配置文件、WebDAV 或 libSQL。文件与 WebDAV 同步需要口令；共享的是分类、AI 判定和偏好。

## 隐私与边界

- 邮件通过 IMAP 收取、通过 SMTP 发送。SQLite 缓存是本地工作数据，不是邮箱的完整备份。
- 账户密码和 AI 密钥通过 Electron `safeStorage` 加密；渲染进程只拿到类型化 API，不会拿到解密后的凭据。
- 开启 AI 后，任务输入（可能包含邮件主题和正文）会发送到你配置的接口。关闭 AI 时，OpenMail 不会发起 AI 请求。
- 跨设备同步只包含分类、AI 判定和少量偏好；邮件正文、账户密码和 AI 密钥不在同步数据中。
- 允许加载邮件中的远端图片时，图片服务器可能收到网络请求。

漏洞报告流程和完整的数据流说明见[安全策略](SECURITY.md)。本 README 不声称零网络请求或零遥测。

## 开发与参与

OpenMail 使用 Node.js 20.19+（20.x 系列）或 Node.js 22.12+。本地 macOS 构建和通讯录原生模块需要 Xcode Command Line Tools。根目录的 `package.json` 只负责转发命令，没有根安装步骤。

**桌面端开发**

```bash
npm --prefix apps/desktop ci
npm run dev
```

**常用检查**

```bash
npm run contracts:check
npm --prefix apps/desktop run lint
npm run typecheck
```

完整的安装、测试、打包和发布流程见
[CONTRIBUTING.md](CONTRIBUTING.md#setup-and-checks)。`npm run dist` 只在本地打包安装包，不会发布版本。

**官网**

```bash
npm --prefix apps/site ci
npm run site:dev
```

**仓库结构**

| 路径 | 内容 |
| --- | --- |
| [`apps/desktop/`](apps/desktop/) | Electron + React 桌面客户端 |
| [`apps/site/`](apps/site/) | 部署到 GitHub Pages 的 Next.js 官网 |
| [`packages/contracts/`](packages/contracts/) | 文案、服务商预设和同步格式的源头 |

## 社区

- [参与贡献](CONTRIBUTING.md) — 开发环境、检查、打包和发布流程。
- [Issues](https://github.com/Rodgervvv/OpenMail/issues) — 缺陷报告和聚焦的功能建议。
- [Discussions](https://github.com/Rodgervvv/OpenMail/discussions) — 使用问题与开放式讨论。
- [安全策略](SECURITY.md) — 私下报告安全问题。
- [行为准则](CODE_OF_CONDUCT.md) — 项目协作的基本约定。

如果 OpenMail 对你有帮助，欢迎点一个 Star，让更多人发现它。

## 许可

OpenMail 以 [MIT License](LICENSE) 发布，基于 Nicolás López 的 mail-samurai 衍生；原始版权声明保留在 [`LICENSE`](LICENSE) 中。
