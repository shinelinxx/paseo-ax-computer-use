---
name: paseo-ax-computer-use
description: Non-intrusive macOS background GUI automation via macOS Accessibility (AXUIElement), ScreenCaptureKit, and process-targeted background virtual pointer/keyboard (ax_list_apps, ax_snapshot, ax_action, ax_screenshot, ax_virtual_input). Use whenever inspecting or operating desktop macOS apps in the background without stealing foreground window focus or moving the user's physical mouse cursor.
---

# Paseo AX Computer Use — Agent 操作规范 (Operating Discipline)

本技能驱动原生 macOS 后台无障碍树（`AXUIElement`）、窗口级后台截屏（`ScreenCaptureKit`）以及进程级后台虚拟指针与键盘输入（`CGEvent.postToPid`），使 Agent 能够在**不切换前台窗口、不抢占用户焦点、不移动物理鼠标**的前提下精准操作原生应用与自绘桌面应用。

所有调用 `ax_*` MCP 工具的 Agent **必须严格遵守以下四条铁律**。

---

## 铁律 1：先读树后操作 (Read Tree Before Acting)

1. 每次调用 `ax_action` 前，**必须先调用 `ax_snapshot(pid)`** 获取目标窗口最新的 1-based 交互元素 `index`。
2. MCP 服务内置防呆守卫（Read-Before-Act Guard）：在当前会话中，若尚未对目标 `pid` 调用过 `ax_snapshot`，直接调用 `ax_action` 会被硬拒绝并返回 `SNAPSHOT_REQUIRED`。
3. 任何会导致 UI 结构变化的操作（点击按钮弹出对话框、切换标签页、提交表单、折叠/展开列表、切换窗口等）完成后，**原有 `index` 立即作废**，继续操作前**必须重新调用 `ax_snapshot(pid)`**。
4. **严禁盲猜、推算或跨步骤复用过期 `index`**；若窗口列表有多个窗口，明确传入 `windowIndex`。

---

## 铁律 2：语义优先，视觉与虚拟指针兜底 (Semantic First, Vision + Virtual Input Fallback)

1. **90%+ 的原生与 Electron 控件交互必须仅用语义树完成**：`ax_list_apps` → `ax_snapshot` → `ax_action`。语义树直接暴露 `role`、`title`、`description`、`label`、`value`、`settableValue`、`windowId` 与 `actions`，速度极快、Token 极省且无像素坐标漂移风险。
2. **严禁把 `ax_screenshot` 或 `ax_virtual_input` 当作常规第一步感知手段**，更不可在每次点击后无脑截图。
3. **仅在以下场景使用视觉与虚拟指针兜底（`ax_screenshot` → `ax_virtual_input`）**：
   - 目标窗口属于自绘 Canvas / Qt / 图表交易客户端（如富途牛牛）/ WebGL / 游戏 / 图形编辑器，导致 `ax_snapshot` 返回的 `contentInteractiveCount < 3`（已排除窗口红绿灯系统按钮）；
   - 自绘代码编辑器或只读富文本控件触发 `ATTRIBUTE_NOT_SETTABLE`，需要后台键盘快捷键（`press_key`，如 `enter`、`cmd+a`、`cmd+s`）或无剪贴板污染的文本输入（`type_text`）；
   - 需要核验视觉布局、图片内容、颜色状态、图表细节或确认被遮挡窗口的真实渲染结果。
4. **先截图再点坐标（Screenshot-Before-Act Guard）**：调用坐标类 `ax_virtual_input`（`click`、`double_click`、`right_click`、`hover`、`drag`、`scroll`）前**必须先调用 `ax_screenshot(pid)`**；优先传入 `windowId`（来自 `ax_screenshot` / `ax_snapshot`）与 `coordinateSpace: "screenshot"`，由底层自动将截图坐标换算为窗口逻辑坐标，杜绝多窗口错位与盲猜坐标。
5. **严禁退化抢鼠标**：当本插件已挂载时，**严禁**通过终端运行 `swift -e`、`cliclick`、`osascript activate` 或发送全局 `.cghidEventTap` / `CGWarpMouseCursorPosition` 来切前台或劫持用户物理鼠标。

---

## 铁律 3：闭环校验 (Closed-Loop Verification)

每次调用 `ax_action` 时，底层都会等待 `verifyDelayMs`（默认 `150` ms）后自动回读元素与窗口状态。返回后**必须逐项核对以下字段**：

| 字段 | 检查目的 |
| :--- | :--- |
| `ok` | 底层 AX API 调用是否返回 `success`（`axStatus === 0`）。 |
| `verified` | 操作效果是否通过闭环验证（如 `set-value` 回读值是否与期望一致）。 |
| `changedFields` | 实际发生变化的属性列表（如 `["value"]`、`["selected"]`、`["windowTitle"]`、`["staticTexts"]`）。 |
| `staticTextsDelta` | 操作后窗口新增的静态文本（用于确认结果刷新、状态提示或报错弹窗）。 |
| `focusPreserved` | 必须为 `true` —— 确认未抢占用户当前前台应用焦点。 |
| `mousePreserved` | 必须为 `true` —— 确认未移动用户物理鼠标光标。 |

- 若 `ok === false` 或 `verified === false`，或 `changedFields` 为空且无法确认业务效果已生效：**严禁盲目连点或重复执行旧 `index`**。必须立即重新调用 `ax_snapshot(pid)` 核对真实 UI 状态，再决定重试、改用其他 `type` 或停止并向用户报告。

---

## 铁律 4：后台静默与安全红线 (Non-Intrusive & Security Blacklist)

1. **全程后台静默**：严格通过后台 `AXUIElement` 与 `ScreenCaptureKit`（`desktopIndependentWindow`）完成交互。**严禁**将目标应用切到前台（如使用 AppleScript `activate` 或不带 `-g` 的 `open`）、**严禁**使用全局模拟键盘/鼠标点击劫持用户桌面。
2. **双层安全黑名单不可绕过**：MCP 层与 Swift 底层同时硬拦截以下敏感应用，任何 `ax_snapshot` / `ax_action` / `ax_screenshot` 调用均会返回 `APP_BLOCKED`：
   - **终端模拟器**：Terminal / 终端、iTerm2、Warp、Kitty、Alacritty、Ghostty、WezTerm、Hyper、Tabby、Termius、Prompt 等；
   - **密码管理器与钥匙串**：1Password、Bitwarden、Keychain Access / 钥匙串访问、Passwords / 密码、KeePassXC、LastPass、Dashlane、NordPass、Enpass 等；
   - **系统认证与权限弹窗**：SecurityAgent、LocalAuthentication UIAgent、CoreAuthUI；
   - **用户自定义黑名单**：通过环境变量 `PASEO_AX_EXTRA_BLOCKED_BUNDLES` / `PASEO_AX_EXTRA_BLOCKED_NAMES` 追加拦截的应用。
3. **密码框禁写**：对 `AXSecureTextField` 执行 `set-value` 会直接返回 `SECURE_FIELD_BLOCKED`。
4. **遇拦即停**：一旦返回 `APP_BLOCKED` 或 `SECURE_FIELD_BLOCKED`，**必须立即停止操作并向用户说明原因**，严禁尝试通过 AppleScript、Shell 脚本或其他工具绕过安全黑名单。

---

## 标准 4 步工作流范例 (Standard 4-Step Workflow)

### Step 1：发现目标应用 (`ax_list_apps`)

```json
// Tool: ax_list_apps
{}
```

从返回结果中定位目标应用，确认 `blocked === false` 且 `windowCount > 0`，记录 `pid`（例如 TextEdit 的 `pid: 48210`）。

### Step 2：读取后台无障碍语义树 (`ax_snapshot`)

```json
// Tool: ax_snapshot
{
  "pid": 48210,
  "windowIndex": 0,
  "maxDepth": 12,
  "maxNodes": 250
}
```

检查返回的 `elements` 与 `staticTexts`：
- 找到目标控件（例如 `index: 14`, `role: "AXTextArea"`, `settableValue: true`）；
- 确认 `focusPreserved === true` 与 `mousePreserved === true`。

### Step 3：执行语义操作并做闭环校验 (`ax_action`)

```json
// Tool: ax_action
{
  "pid": 48210,
  "windowIndex": 0,
  "index": 14,
  "type": "set-value",
  "value": "Meeting notes updated in background.",
  "verifyDelayMs": 150
}
```

核对返回结果：
- `ok: true`, `verified: true`
- `changedFields: ["value"]`
- `focusPreserved: true`, `mousePreserved: true`

支持的操作类型 `type`：`press`、`set-value`、`scroll`（配合 `deltaX`/`deltaY`）、`scroll-to-visible`、`increment`、`decrement`、`confirm`、`cancel`、`show-menu`、`pick`、`focus-element`。

### Step 4：刷新语义树或按需视觉与虚拟指针兜底 (`ax_snapshot` / `ax_screenshot` / `ax_virtual_input`)

- 若需继续操作后续原生控件：重新调用 `ax_snapshot({ pid: 48210 })` 获取最新 `index`；
- 仅当无障碍树稀疏（`contentInteractiveCount < 3`，如自绘 Canvas / Qt / 图表客户端）或需要快捷键/自绘输入时，调用 `ax_screenshot` + `ax_virtual_input`：

```json
// Tool: ax_screenshot
{
  "pid": 48210,
  "windowIndex": 0,
  "maxWidth": 1280,
  "quality": 0.72,
  "format": "jpeg"
}
```

```json
// Tool: ax_virtual_input (Visual fallback with screenshot-pixel auto-scaling)
{
  "pid": 48210,
  "windowId": 26302,
  "type": "click",
  "x": 420,
  "y": 185,
  "coordinateSpace": "screenshot",
  "verifyImage": true
}
```

支持动作：`click`、`double_click`、`right_click`、`hover`、`drag`（配合 `toX`/`toY`）、`scroll`（配合 `deltaX`/`deltaY`）、`press_key`（如 `"cmd+a"`、`"enter"`）、`type_text`（Unicode 直输、不污染系统剪贴板）。若用户在执行过程中按下物理 `Esc` 或快速晃动物理鼠标（>120pt），底层立即急停并返回 `EMERGENCY_STOP`。

---

## 常见错误码处理表 (Error Code Remediation)

| 错误码 (`errorCode`) | 触发原因 | 标准处理动作 |
| :--- | :--- | :--- |
| `ACCESSIBILITY_DENIED` | 宿主进程未获 macOS 辅助功能权限 | 立即停止并提示用户前往「系统设置 → 隐私与安全性 → 辅助功能」勾选 Paseo（或当前终端）后重试。 |
| `SCREEN_RECORDING_DENIED` | 宿主进程未获 macOS 屏幕录制权限 | 仅影响 `ax_screenshot`；提示用户前往「系统设置 → 隐私与安全性 → 屏幕录制」勾选 Paseo（或当前终端）并**重启宿主进程**；如非必需可继续用语义树完成任务。 |
| `APP_BLOCKED` | 目标应用命中终端/密码管理器/认证代理或自定义安全黑名单 | **立即停止，严禁绕过**；向用户明确说明该应用受安全策略保护，需由用户自行操作。 |
| `SNAPSHOT_REQUIRED` | 当前会话尚未对该 `pid` 调用 `ax_snapshot` 就直接调用 `ax_action` | 先调用 `ax_snapshot({ pid })` 读取最新元素 `index`，再执行 `ax_action`。 |
| `SCREENSHOT_REQUIRED` | 当前会话尚未对该 `pid`/`windowId` 调用 `ax_screenshot` 就直接调用坐标类 `ax_virtual_input` | 先调用 `ax_screenshot({ pid, windowId })` 获取最新画面与坐标尺寸，再执行 `ax_virtual_input`。 |
| `EMERGENCY_STOP` | 用户按下物理 `Esc` 键或快速晃动物理鼠标中止了虚拟输入 | **立即停止所有自动化动作**，向用户确认是否需要继续或接管。 |
| `ELEMENT_NOT_FOUND` | 传入的 `index` 已过期、越界或界面结构已变更 | 重新调用 `ax_snapshot({ pid, windowIndex })` 获取最新树与 `index` 后再操作（必要时调高 `maxDepth`/`maxNodes` 或传 `includeAll: true`）。 |
| `ATTRIBUTE_NOT_SETTABLE` | 目标控件不允许直接写入 `AXValue`（如非可写控件或只读字段） | 检查该元素的 `actions` 与 `settableValue`；若为按钮/选项应改用 `press`/`pick`/`increment`/`decrement`，若为自绘编辑器可按需改用 `ax_virtual_input(type="type_text"|"press_key")`。 |
| `SECURE_FIELD_BLOCKED` | 尝试对密码框（`AXSecureTextField`）调用 `set-value` 或虚拟键盘输入 | **立即停止**；严禁写入密码字段，交由用户手动输入。 |
| `NO_WINDOW_FOUND` / `WINDOW_NOT_FOUND` | 目标应用当前无可用窗口或指定 `windowIndex`/`windowId` 越界/失效 | 重新调用 `ax_list_apps` 或 `ax_snapshot` 获取最新有效窗口列表。 |
| `APP_NOT_FOUND` | 指定 `pid` 对应进程已退出或不存在 | 重新调用 `ax_list_apps` 获取当前有效 `pid`。 |
