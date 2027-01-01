# OpenMail 选中态可辨识性盘点

> 盘点日期：2026-12-31
> 范围：当前 Mac 工作区中的桌面端共享渲染层 `apps/desktop/src/renderer`。重点检查导航当前项、按钮按下态、列表/候选项高亮和开关等“当前选中 / 已激活”状态；不包含 Windows 侧独立维护与测试范围。

## 本次已完成

`AddAccountDialog` 的「拉取邮件范围」已改为明确的选中态，见 `apps/desktop/src/renderer/src/components/add-account-dialog.tsx:422`：

- 已选项：主色边框、1px 主色 ring、12%/15% 主色底、600 字重和明确的勾选图标。
- 未选项：弱化文字，保留较轻的边框与 hover；隐藏勾选图标但占位，避免切换时按钮宽度跳动。
- 保留 `aria-pressed`，并补充 `data-selected`，鼠标与键盘切换后状态一致。
- 已在真实 Electron 界面验证浅色/深色主题、默认选中、点击切换和键盘切换；计算样式与视觉截图均能清楚区分选中项。

## 根因

问题不是单个按钮造成的，而是浅色主题的一组状态色过于接近背景：

- `apps/desktop/src/renderer/src/assets/base.css:8-23`：`--background` 为 `oklch(1 0 0)`，`--surface` 为 `oklch(0.965 0.002 260)`，而 `--accent`、`--muted`、`--secondary` 都是 `oklch(0.97 0 0)`。
- 因此，直接使用 `bg-accent` 或 `bg-muted` 表示选中/按下时，在白色或浅色 surface 上几乎看不出底色变化；旧版本次目标使用的 `variant="secondary"` 正属于这种情况。
- 默认关闭“使用系统强调色”时，浅色侧栏 `--sidebar` 约为 98% 亮度、`--sidebar-accent` 约为 95.9% 亮度，导航激活底与背景也很接近。
- 深色主题下 accent/muted 相对背景更明显；开启系统强调色后，`--primary` 与侧栏 accent 会带入系统色，部分问题会缓解。但默认的浅色中性主题仍需要单独保证可辨识性。

## 统一建议

对所有“持续选中 / 当前 / 按下”的控件，采用同一套明显高于 hover 的状态：

- **选项与按下按钮**：主色边框 + `bg-primary/10` 左右的主色底 + 1px 主色 ring + 加粗；持续选中时再加 `CheckIcon`、实心图标或其他非纯颜色线索。
- **导航当前项**：使用主色底/边框，并加左侧指示条或主色图标；激活态不能与 hover 使用同一套浅灰底。
- **下拉候选项**：键盘当前高亮行使用更强的底色或 ring；已选值另加勾选标记，不能只依赖 `bg-accent`。
- **状态语义**：继续保留 `aria-pressed`、`aria-current`、`aria-expanded`、`data-active` 等语义状态，视觉样式与语义同时更新。

本次「拉取邮件范围」的样式可作为统一基线：`border-primary + bg-primary/12 + ring-1 ring-primary + font-semibold + CheckIcon`，深色主题按现有暗色变量适度提高底色透明度。

## 全量盘点

### 高：与本次问题同类，默认浅色下明显偏弱

| 位置 | 当前表现 | 影响 | 建议 |
| --- | --- | --- | --- |
| 设置页左侧导航：`apps/desktop/src/renderer/src/pages/settings/layout.tsx:63-72` | 激活项仅用 `bg-sidebar-accent + font-medium + text-sidebar-accent-foreground`；浅色下底色几乎与 settings 的 `surface` 同色 | 切换 AI、账户、外观等设置分区时，当前分区主要只能靠略深的文字判断 | 增加主色底/左侧指示条/主色图标；与 hover 区分 |
| 全局侧栏当前项：`apps/desktop/src/renderer/src/components/ui/sidebar.tsx:460`，由 `apps/desktop/src/renderer/src/components/app-sidebar.tsx:281,322,356,374,417` 标记 | `data-[active=true]` 与 hover 都使用 `bg-sidebar-accent`；浅色下 95.9% 对 98% 背景差异很小 | 邮箱视图、智能板块、账户文件夹和“设置”入口无法一眼看出当前所在位置 | 单独定义当前项样式；增加左侧指示条或主色 tint |
| 收件箱开关型按钮：`apps/desktop/src/renderer/src/pages/inbox.tsx:1484-1489`（仅显示未读）及 `:2007-2011`（红旗/重要/待回复使用的 `ToolbarButton`） | 按下后仅 `bg-muted text-foreground`；实测浅色为 `oklch(0.97 0 0)` 底，图标仍为线框 | 无法确认未读筛选是否开启，以及红旗、重要、待回复是否已经生效 | 使用主色底 + ring/边框，并配合实心图标或勾选标记表达开启 |
| 下拉/联想候选高亮：基础项 `apps/desktop/src/renderer/src/components/ui/command.tsx:130`；地址联想 `apps/desktop/src/renderer/src/components/address-input.tsx:245-251`；AI 模型列表 `apps/desktop/src/renderer/src/pages/settings/ai.tsx:546-554` | 键盘高亮/当前模型使用 `bg-accent`，浅色接近白色；当前模型也没有勾选标记 | 地址自动完成用方向键选择时看不出焦点；模型列表难以确认当前行与已保存模型 | 候选行改用明显底色/ring；已选模型加 `CheckIcon` 或独立已选标记 |

### 中：可以辨认，但主要依赖浅灰底或小勾，建议一并统一

| 位置 | 当前表现 | 影响 | 建议 |
| --- | --- | --- | --- |
| 应用图标选择：`apps/desktop/src/renderer/src/pages/settings/appearance.tsx:130-160` | 选中项没有卡片底、边框或 ring，仅标签变为主色文字并出现 14px 勾；图标本体大小不变 | 在四个图标缩略图之间需要寻找下方的小勾，整体轮廓不够明确 | 为选中项增加外框/ring/主色浅底，把勾放在图标角标或卡片内 |
| 智能板块邮件选中项：`apps/desktop/src/renderer/src/pages/smart-board.tsx:175-191` | `border-primary/20 bg-primary/10`，标题变为 `text-primary`；浅色下主色与前景色都接近黑色 | 有浅灰块可辨，但没有 ring/勾，和 hover 的差异仍偏弱 | 采用统一强选中配方，至少加主色 ring 或明显左侧条 |
| 智能板块设置选中卡片：`apps/desktop/src/renderer/src/pages/settings/smart-boards.tsx:260-273` | `border-primary/45 bg-primary/8`；所有卡片图标本身就是 `text-primary`，选中项只多出偏浅的填充和边框 | 实测浅色下可见，但视觉权重低于右侧编辑内容，容易像普通卡片 | 增加主色 ring/勾选或更明确的主色边框与左侧指示 |
| 分类图标选择器：`apps/desktop/src/renderer/src/pages/settings/categories.tsx:88-94` | 选中项为 `bg-accent text-foreground ring-2 ring-ring`；浅色填充几乎不可见，主要靠 2px ring | 2px ring 尚可辨认，但没有勾且与其他 `bg-accent` 候选不分层；也未暴露 `aria-pressed/aria-selected` | 保留横跨暗色都明显的 ring，并加统一主色边框或勾选标记，补语义状态 |
| Select 菜单键盘焦点：`apps/desktop/src/renderer/src/components/ui/select.tsx:98-113` | 已选项有明确 `CheckIcon`，但键盘移动时的当前行仍是 `focus:bg-accent`，浅色接近白色 | 已选项本身基本清楚；用方向键在菜单中移动时，当前高亮行很难追踪 | 仅加强 `focus` 行的底色/ring，不要移除现有勾选指示 |

### 低：有上下文兜底，可顺手统一

| 位置 | 当前表现 | 影响 |
| --- | --- | --- |
| 邮件同步详情展开按钮：`apps/desktop/src/renderer/src/assets/main.css:270-272` | 展开时仅加 `var(--muted)` 背景，chevron 不旋转；浅色下底色很淡 | 打开后弹层本身可见，所以影响较低；可加主色 tint、旋转箭头或明确的展开容器 |
| 写信 AI 提示开关：`apps/desktop/src/renderer/src/components/compose-dialog.tsx:668-676` | 打开提示面板后仅 Sparkles 图标变为主色 | 面板展开提供主要反馈；若与其它按下按钮统一，建议加 `aria-expanded` 和相同激活样式 |

### 已检查，目前无需按同类问题处理

- `SettingsAppearancePage` 的 `ChoiceRow`（主题/窗口样式/语言）：虽有浅色 tint，但已有主色边框、实心单选圆点与勾，整体清楚。
- 各开关：菜单栏、AI 总开关、智能板块启用、发件人聚合都通过轨道颜色和滑块位移同时表达，状态清楚。
- 收件箱邮件选中行：使用独立的蓝色 `--mail-selection` / `--mail-flat-selection` tint，不是近白灰色，浅深主题均可辨。
- Radix `SelectItem` 的已选项：有独立 `CheckIcon` 指示，选中值本身清楚；只需补强上面的键盘焦点行。
- AI 协议分段按钮（`settings/ai.tsx:380-395`）：选中项已有不透明主色边框、10% tint 与加粗，虽没有勾但对比足够。
- 智能板块设置的“新建板块”按钮：选中时用实心主按钮、未选中用 outline，差异明确。
- 跨设备同步方式选择：选中后切换到详情页并提供“更改方式”，属于进入式流程，不是持续并列选项。
- 收件箱分类折叠按钮：通过 chevron 旋转和内容区域共同表达展开状态。
- 原生 checkbox（如加载远程图片、仅接收分类结果）：浏览器原生勾选外观明确。

## 验证记录

- `apps/desktop/node_modules/.bin/biome check apps/desktop/src/renderer/src/components/add-account-dialog.tsx`（从仓库根目录执行）：通过。
- `npm run build`：主进程、preload、renderer 类型检查及构建通过。
- 真实 Electron 验证：在浅色/深色主题打开设置 → 账户 → 添加账户，确认仅一个选项为 `aria-pressed="true"`；选中与未选中按钮宽度一致，勾选图标可见；点击及 Enter 切换正确。
- `npm --prefix apps/desktop run check:smart-boards`：通过，确认本轮修改未影响智能板块的一键已读、预览和回归检查。
- 盘点方式：枚举全部 `aria-pressed`、`aria-selected`、`aria-checked`、`aria-expanded`、`data-active`、`isActive`、条件类名与主题 token，并用真实 Electron 页面抽查设置导航、AI 协议、应用图标、智能板块设置、收件箱按下态及侧栏样式。
