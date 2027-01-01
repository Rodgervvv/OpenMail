# OpenMail 平台开发计划

2026-12-18 · 代码基线 `v2.1.0` / `9b98929` · 当前处于 W0，尚未通过桌面验收。

> **进展（2027-01-01）**：桌面端已推进到 `3.0.0`，新增 MCP 服务（见 [MCP 服务使用指南](../mcp-service.md)）；移动端 `apps/ios` 与 `apps/android` 的首版 `1.0.0` 源码预览已进入仓库（见 [移动端实施规格](mobile-implementation.md)）。下方「当前事实与证据」保留 2026-12-18 的基线记录，Windows 真机与双架构验收仍未在本次完成。

**先把同一版本的 Mac 与 Windows 跑通，再进入移动端开发。** Windows 沿用 Electron 主干。收发、数据、AI 和智能板块使用相同的业务规则。系统能力按任务验收，例如 Mac 菜单栏和 Windows 托盘都要能查看未读、定位邮件、写信、同步和退出。

- [桌面对照验收表](desktop-parity.md)用于逐项记录基准、复现、修复和复测。
- [移动端产品与实现规格](mobile-implementation.md)包含开工前的产品定义、界面流程、数据契约、技术验证和两端代码任务。现在可以评审方案，W4 通过前不启动移动端工程。

## 1. 当前事实与证据

| 范围 | 已确认 | 仍缺的证据 |
| --- | --- | --- |
| 基准版本 | 本地标签对应 9b98929，后续 5d3b417 仅涉及官网、部署与说明。[桌面包](../../apps/desktop/package.json)为 2.1.0，锁定 Electron 39.8.8。本机已安装的 Mac 应用版本为 2.0.0 | 独立目录的同提交 Mac 2.1.0 包和两种 Windows 安装结果。旧版本仅用作升级起点 |
| 桌面分发 | [构建配置](../../apps/desktop/electron-builder.yml)指定 Mac 两架构及 Windows 单一 NSIS 双架构安装包，卸载默认保留应用数据 | 产物指纹、实际进程架构、原生 SQLite 加载、安装升级、卸载重装和签名状态 |
| 持续集成 | [CI](../../.github/workflows/ci.yml)在 Ubuntu 跳过安装脚本，执行静态检查、协议测试和构建 | Windows 原生安装脚本、窗口和托盘、系统存储、打包版启动不在覆盖范围 |
| 移动端 | 当前只有 `apps/desktop`、`apps/site` 和 `packages/contracts`。历史提交 `cba41c6` 包含已移除的原生 Mac 项目 | 没有现成的 iOS 或 Android 目标。旧 Swift 收发均缺 STARTTLS，设备同步只有占位 |
| 交互遗留 | [上一轮状态盘点](interaction-states-audit.md)记录了写信与设置初始化问题。当前路由已变化 | 逐一复现后定级。尤其要区分两端共有的缺陷和 Windows 独有差异 |

### 本次实际执行

在 Mac arm64、Node 26.11.1 上，以下命令均返回成功。桌面脚本使用本地已装依赖，未重装或替换系统应用。

| 命令 | 覆盖范围 |
| --- | --- |
| 根目录 `npm run contracts:check` | 3 份生成文件一致，6 个 OMSYNC1 向量通过 |
| `apps/desktop` 下分别运行 `npm run lint`、`npm run typecheck`、`npm run check:sender-grouping` | 128 个文件、主进程与渲染层类型、发件人分组 |
| `npm run check:sync`、`npm run check:device-sync` | 加密往返、合并冲突、错误口令、隔离环境中的文件夹、WebDAV 和 libSQL |
| `npm run check:release` | 模拟发布、权限、邮件协议、AI、更新路由与脚本语法 |
| `npm run agent:smoke`、`npm run check:menu-bar`、`npm run check:smart-boards` | 源码构建后隔离启动 Electron，检查 SQLite、preload、常驻重开、板块预览与应用、重启持久化。5,000 封样本的板块与收件箱切换单次用时 1,444 ms |

本次没有运行 Windows、安装包升级、生产邮箱、用户配置的 AI 服务或移动端。单次样本耗时只作复测参考。已有检查不能直接填入打包版验收栏。

## 2. 交付顺序

工期是单人全职的初估，单位为人日。假定可用两种 Windows 架构的测试环境、独立测试邮箱和测试服务。设备排队、外部账号开通、签名申请、审核等待另计。W1 和 M2 结束时分别按实测重估。每行完成后才进入下一行。

| 顺序 | 工作包 | 预计 | 完成标志 |
| --- | --- | ---: | --- |
| W0 | 固定 Mac 版本、测试数据和功能基准 | 1–2 | 每项有 Mac 预期与实测，已知共性缺陷有编号 |
| W1 | Windows 安装、启动和自动化环境 | 2–4 | x64、ARM64 均能原生启动，安装版冒烟可重复 |
| W2 | 修复系统能力与界面差异 | 4–7 | 托盘、任务栏、联系人、外观、权限、快捷键逐项通过 |
| W3 | 核心邮件、AI、设备同步和异常恢复 | 4–8 | 两架构与 Mac 对照通过，共享代码修复完成双端回归 |
| W4 | 升级、发布候选复测和桌面验收 | 2–4 | 同一候选提交的验收表完整，通过下方放行规则 |
| M0–M1 | 用验收结果定稿移动端需求、原型、接口和测试数据 | 3–5 | 产品行为和异常分支均有用例，测试数据可复用 |
| M2 | iOS、Android 各做独立技术验证 | 5–8 | 两端均交付可运行验证样例，关键依赖与最低系统版本确定 |
| M3–M6 | 建工程，实现账号、同步、阅读和写信 | 20–32 | 两端可独立完成真实收发、离线阅读和失败恢复 |
| M7–M9 | AI、板块、设备互通、后台、真机内测 | 18–30 | 两端满足[移动端验收条件](mobile-implementation.md)，生成可安装内测包 |

桌面预计 **13–25 人日**，移动端首轮内测预计 **46–75 人日**。M2 的试验代码独立存放，验证失败先替换技术方案。移动端产品代码从 M3 开始。公开发布另作决定。

## 3. Windows 任务拆分

以下相对路径以 [apps/desktop](../../apps/desktop) 为根。每个工作包按“复现用例 → 最小修复 → 加回归测试 → 三列复测”交付，记录修复提交与复测包的对应关系。

### W0　确定基准

- [ ] 从同一提交构建独立的 Mac 包与 Windows 包，记录架构、签名、SHA-256 和原生模块版本。保留旧安装和用户配置。按[验收表](desktop-parity.md)准备空白、存量和故障数据。Windows 安装流程与告警复核见[安装器待办](windows-installer.md)。
- [ ] 用 Mac 打包版逐项录入基线。核对 `src/renderer/src/App.tsx` 路由与实际菜单。当前 `/settings/categories` 重定向到 `/settings/smart-boards`，旧 `SettingsCategoriesPage` 仍有源码。验证分类编辑是否可达，若缺失，在智能板块设置中补分类入口，保留旧链接重定向，更新使用说明。
- [ ] 对照上轮盘点重测写信、AI、同步、权限与板块。Mac 上也出现的丢稿、覆盖配置等问题纳入 W3 修复，禁止把缺陷当作目标行为。

### W1　先让 Windows 的结果可信

- [ ] 首项检查 `src/main/window-style.ts`。当前非 Mac 分支仍调用仅面向 Mac 的 `setVibrancy(null)`，启动路径在主窗口显示前经过此处。先用空白配置抓启动日志，再把调用限定在 Darwin，Windows 走可读的实色底。加不提供该方法的窗口替身测试。此处是静态风险，尚未确认发生崩溃。
- [ ] 在干净 Windows 环境运行 `npm ci`，检查 `native/mac-contacts-native/package.json` 的无条件 `node-gyp rebuild` 和 Objective-C++ 绑定。按平台跳过 Mac 编译，并回归 Mac 原生通讯录。核查 `scripts/before-build.cjs`、`scripts/build-all.mjs` 打包前后依赖恢复、Windows 子进程启动及 SQLite ABI。
- [ ] 修正 `agent/smoke.mjs` 的 URL 路径转换，使用 `fileURLToPath`。它与 `scripts/smoke-packaged.mjs` 都依赖外部 `sqlite3`，给测试环境显式安装并预检，或共用独立只读查询工具。覆盖含中文和空格的用户目录。
- [ ] 在根目录 CI 增加 Windows 作业，真实安装依赖并执行构建、协议与启动检查。需要 Bash 的发布模拟保留在原作业。安装包可从 Mac 构建后转给 Windows 测试。两种架构分别运行 `check:packaged`，缺少交互桌面的作业不能代替托盘和安装器人工验收。

### W2　补齐可见的平台差异

- [ ] 在 `src/shared/settings.ts`、`src/main/ipc.ts`、`src/preload/index.ts` 增加只读系统能力信息，供外观、权限、联系人、常驻设置及写信复用。渲染层不直接读取 Node。对每个开关测试打开、关闭、重启、能力不可用。
- [ ] `src/main/index.ts` 按平台处理当前统一设置的 `hiddenInset`。Windows 验证原生最小化、最大化、关闭、拖动、贴靠、双屏缩放和深浅色。同步检查 `window-style.ts`、`app-icon.ts` 与外观设置。不支持的材质选项隐藏，系统强调色不可用时提供明确默认色。
- [ ] `src/main/menu-bar.ts` 已有托盘点击、菜单和提示。当前数字标题只给 Mac，`window-style.ts` 对 Windows 也调用 `app.setBadgeCount`。改为 Windows 主窗口使用 `setOverlayIcon`，窗口关闭常驻时由托盘提供未读信息，重开恢复。分开验证数字开关、归零和主题切换。参照 [Electron app](https://www.electronjs.org/docs/latest/api/app) 与 [BrowserWindow](https://www.electronjs.org/docs/latest/api/browser-window)，以锁定版本类型和实机结果为准。
- [ ] `permission-gate.ts`、`mac-contacts.ts` 已有平台判断。Windows 保留 `contacts-store.ts` 收发历史联想，补本地 vCard 导入、去重、刷新和清除导入来源，保留历史联系人。若要求持续读取系统通讯录，单列差异，不能将文件导入标为系统直连。凭据仍走 `safeStorage`，拒绝明文回退。
- [ ] `src/renderer/src/components/compose-dialog.tsx` 有固定 ⌘ 热键，文案源也含 Mac 专属提示。统一按平台渲染 Ctrl / ⌘、菜单栏 / 托盘、系统外观和凭据说明。改根目录 `packages/contracts/i18n/messages.json` 后运行 `npm run contracts:generate` 和 `npm run contracts:check`。

### W3　修复业务差异和两端共有问题

- [ ] **收发与恢复**　沿 `account-add.ts → imap-sync.ts → sync-scheduler.ts → shared/mail-sync-summary.ts` 检查单账号重试、文件夹状态、离线和恢复。补登录失败、断网重连、UIDVALIDITY 改变与服务器缺少文件夹的自动化。检查 `smtp-send.ts` 对发送结果不确定的提示。
- [ ] **状态与数据**　在 `App.tsx`、`compose-dialog.tsx` 和 `pages/settings/` 注入 1 秒延迟、拒绝、并发返回。首次读取失败可重试，刷新失败保留旧值，写入失败保留输入，部分成功逐项提示。顺带核对侧栏计数、权限弹窗、板块旧数据提示、路由错误恢复、地址联想与关于页。
- [ ] **智能处理**　比对 `ai-json.ts`、`ai-auto.ts`、`verification.ts`、`smart-boards.ts` 与 `messages-store.ts`。相同模拟响应下判定一致。真实服务只验连接、可用性与恢复，不要求生成文本逐字相同。
- [ ] **跨设备**　使用 `device-sync/` 三种传输做互通，检查盘符、文件占用、超时与写入失败。特别验证 `engine.ts` 在下载失败前已记录 ETag 的路径，下一轮同一版本应重试，失败下载不能被永久跳过。

### W4　桌面放行

- [ ] 同一候选提交完成干净安装、从 2.0.0 升级、受控更新、异常中断、卸载重装和恢复演练。重新执行完整检查。共享代码有变更时重跑 Mac，同步格式变化时重跑所有传输。
- [ ] [桌面验收表](desktop-parity.md)每项有构建信息、结果和证据。数据丢失、凭据泄露、错误发信、无法启动为 P0。主流程失效、未实现的功能差异、错误且不可恢复的状态为 P1。P0/P1 全清，未测或阻塞不能放行。
- [ ] 只允许不影响任务完成的 P2 外观细节留在清单中，逐项记负责人和复测节点。平台替代方案需要明确写出能力差异并确认可接受，否则仍按 P1 跟踪。归档验收记录、更新安装与已知限制说明后，再开启 M0。

**下一项可执行任务**　W0 先完成 Mac 基准，W1 在两种 Windows 架构上优先复测 D01 启动和 D02 数据迁移。若 Windows 启动失败，保留原始错误和失败包，先处理 W1 的首窗与原生模块问题，再继续其他用例。
