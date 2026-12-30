# OpenMail Windows 安装器与发布待办

## 当前状态

| 项目 | 已核实的结果 |
| --- | --- |
| 公开版 v2.2.0 | 一键安装包的 SHA-256 为 `e58b622d5ef40b1d4192e813642bd5609209b956541726e7f7a0b1f3b9a276d2`，与本地保存的 GitHub Release 记录一致。Authenticode 状态为 `NotSigned`。 |
| 本地测试包 | `apps/desktop/release/OpenMail-2.2.0-win-setup.exe`，SHA-256 为 `92987609e849896a5bfa2f18041a2bec5db84f4f1ee4254f6a6a610f0356a0e4`。大小及 SHA-512 与 `latest.yml` 一致。安装器未签名，23 个受检文件中 4 个签名有效，19 个未签名。安装后的卸载器也未签名。 |
| 安装向导 | 手动首次安装和重装均依次显示语言、欢迎页、安装范围、安装目录、快捷方式与路径确认、安装进度和完成页。默认当前用户，可选所有用户。运行 OpenMail 默认不勾选。 |
| 卸载向导 | 通过 Windows“已安装的应用”、安装目录内的 `Uninstall OpenMail.exe` 或开始菜单的“卸载 OpenMail”启动。选择开始菜单快捷方式时会同时添加启动和卸载入口。卸载向导显示安装目录，确认后移除程序、快捷方式和安装记录，默认保留用户数据。 |
| 架构 | 安装器包含 x64 和 ARM64 两套应用。SQLite 原生模块的 PE 机器类型分别为 `8664` 和 `AA64`。macOS 通讯录模块仅在 Darwin 安装。 |
| 发布检查 | `npm run lint`、`npm run check:release` 和 Windows x64 打包版冒烟测试已通过。临时配置下验证了界面、preload、SQLite 建表和退出。 |
| 360 告警 | 旧日志提到 `%TEMP%\NSH77EC.TMP\USERINFO.DLL`。用 7-Zip 的 NSIS 模式检查公开包和本地候选包，两份插件清单都没有该文件。来源和实际写入目标仍待确认。测试机的 Defender 服务未运行，正式扫描待补。 |

## 已完成

- [x] 配置英语、简体中文、繁体中文、日语、韩语安装界面，支持更改安装目录。安装器语言只控制向导。
- [x] 重装时优先使用当前安装范围的 `InstallLocation`。主记录缺失时尝试读取 Windows 卸载记录中的 `InstallLocation` 或旧版 `UninstallString`。确认目录内有主程序和卸载器后预填路径。用户可直接点击“下一步”沿用该路径。
- [x] 用公开版 v2.2.0 在测试目录创建安装记录，临时移开主路径值，验证新向导能从旧版卸载命令恢复原目录。恢复主记录后，在目录页未修改输入框的情况下完成原地重装。
- [x] 通过安装目录中的卸载器和开始菜单入口分别核对确认页并取消。用开始菜单和 Windows 登记的卸载命令分别完成卸载，验证退出码、程序目录、快捷方式及注册表清理。关闭开始菜单选项后仍可通过 Windows 卸载。
- [x] 在本次候选包中复测目录迁移及静默更新，核对应用和卸载快捷方式的目标。卸载及重新安装后，原有邮件数据库的 SHA-256 与测试前一致。
- [x] 在 Windows 11 x64 版本 26100 上使用正式构建命令生成的 EXE 验证。五种语言均通过欢迎页、安装范围、目录和选项页，取消后保留原安装。返回目录页再前进时保留快捷方式选择。
- [x] 在独立目录安装公开版 v2.2.0，再无参数启动本地包。向导识别已安装版本，预填原目录，允许更换至含中文和空格的新目录。安装后旧程序已移除，新程序、快捷方式和卸载入口均指向新目录。
- [x] 原目录重装默认沿用已有快捷方式。实际安装覆盖桌面和开始菜单快捷方式的四种组合。两次使用 `--updated /S` 验证静默更新，保留原目录和快捷方式选择。
- [x] 新目录和已有空目录均可使用。安装路径与确认页一致，允许自定义文件夹名称。含其他文件的目录会提示重新选择。已安装的 OpenMail 目录可直接重装。
- [x] 重复打开安装器时，第二个实例在选语言前退出，原向导仍可操作。单独启动本地包时未复现选语言后退出的情况。
- [x] 已安装的 x64 程序通过 `check:packaged`。测试结束后卸载临时安装，核对了卸载记录、快捷方式和程序目录，恢复原安装包缓存。用户原有 `cache.sqlite` 的 SHA-256 与测试前一致。
- [x] 使用项目的 electron-builder 配置生成双架构安装器。本次因旧向导占用输出文件，先在独立目录构建，验证后将同一份安装包和清单放回 `release`。核对两份 `app.asar` 的内容，均已排除 macOS 通讯录插件。主程序与 SQLite 的机器类型一致。
- [x] 当前用户首次安装默认目录通常为 `%LOCALAPPDATA%\Programs\OpenMail`。重装时以当前安装范围登记的路径为准。
- [x] 限定 macOS 原生依赖的安装平台，处理 Windows 构建中缺少通讯录插件的情况。
- [x] 配置 SHA-256 签名。Windows 宿主在安装包交给上传流程前核验安装器和两份应用目录内的 EXE、DLL、NODE 文件。
- [x] 验证缺少证书时发布构建提前退出，强制验签拒绝未签名安装器。修复 Git Bash 测试路径和 SQLite 的 Windows 换行解析。

## 待办与验收标准

| 优先级 | 责任人 | 待办 | 通过条件 |
| --- | --- | --- | --- |
| P0 | 项目维护者 | 配置受信任的代码签名身份 | 使用 Windows 证书库中的硬件密钥或签名服务提供的 PFX。安装器、主程序及卸载器均能看到预期发布者。 |
| P0 | 发布负责人 | 构建签名候选包 | 两种架构的程序、安装器、DLL 和原生模块均为 `Valid`。安装器与主程序的证书指纹一致且带时间戳。更新配置中的发布者与证书一致。 |
| P0 | Windows 测试 | 签名包原生安装 | 在 ARM64 设备上完成安装和冒烟测试，在 x64 和 ARM64 上复测签名包。核对默认目录、实际进程架构、快捷方式和卸载入口。 |
| P0 | Windows 测试 | 复测 360 和 Defender | 记录同一签名包的 SHA-256、产品及病毒库版本、告警时间、进程、检测名、文件哈希、写入目标和处理结果。核对是否出现实际系统目录写入。 |
| P1 | Windows 测试 | 所有用户安装和跨版本升级 | 在独立测试机验证管理员授权、所有用户安装、运行中升级和通过应用触发的自动更新。用测试邮箱核对跨版本升级后的历史数据。 |
| P1 | 发布负责人 | 验证下载信誉和处理误报 | 从真实下载渠道测试 SmartScreen。对确认的误报向对应厂商提交复核，记录工单与复测结果。发布说明列出发布者及 SHA-256。 |

## 签名与复测

在仓库根目录的 `.signing/release.env` 或构建环境中配置以下一种方式。证书和密码保存在仓库外或被忽略的 `.signing` 目录中。

- Windows 证书库或硬件令牌使用 `WIN_CSC_THUMBPRINT`，填 40 位十六进制证书指纹。签名机需要能访问对应私钥。
- PFX 使用 `WIN_CSC_LINK`，例如 `.signing/windows-cert.pfx`。有密码时设置 `WIN_CSC_KEY_PASSWORD`。相对路径以仓库根目录为准。
- Windows 本地测试用 `npm run dist:win`。发布前用 `npm run dist:win -- --prepare-release` 生成候选包。macOS 交叉打包使用 PFX，需将生成的同一份产物复制到 Windows 做验签。
- Windows 上的签名检查会列出本地未签名文件。发布构建要求全部通过。安装后另查 `Uninstall OpenMail.exe` 的签名，并对照 [跨平台验收表](desktop-parity.md) 的 D01、D02、D19。

```powershell
$setup = Get-Item apps/desktop/release/OpenMail-*-win-setup.exe
Get-FileHash -LiteralPath $setup.FullName -Algorithm SHA256
Get-AuthenticodeSignature -LiteralPath $setup.FullName | Format-List Status,SignerCertificate,TimeStamperCertificate
npm --prefix apps/desktop run check:packaged -- "$PWD\apps\desktop\release\win-unpacked\OpenMail.exe"
```

冒烟测试需要 `sqlite3` 在 PATH 中。每次复测记录系统版本、架构、安装器哈希和实际步骤。用户数据以 Electron 的 `userData` 路径为准。

SmartScreen 会结合发布者和文件的信誉判断，新签名文件仍可能出现提示。杀软告警需要依据具体样本和检测记录复核。[微软 SmartScreen 说明](https://learn.microsoft.com/en-us/windows/apps/package-and-deploy/smartscreen-reputation) · [微软误报提交入口](https://www.microsoft.com/en-us/wdsi/filesubmission) · [electron-builder 签名配置](https://www.electron.build/v26/docs/features/code-signing/code-signing-win/)
