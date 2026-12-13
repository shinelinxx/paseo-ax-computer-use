# Paseo AX Computer Use (`paseo-ax-computer-use`)

非侵入式 macOS 后台 GUI 自动化 Paseo 插件与独立 MCP 服务：基于 macOS 原生 `AXUIElement`（无障碍语义树）与 `ScreenCaptureKit`（窗口级后台截屏），让 AI Agent 在**不抢占前台窗口焦点、不移动物理鼠标光标**的前提下读取、操作并核验桌面应用。

---

## 核心特性

- **零焦点抢占 & 零鼠标劫持**：直接通过进程级 `AXUIElement` 与 `ScreenCaptureKit` 操作后台窗口，每次返回 `focusPreserved` 与 `mousePreserved` 实时校验字段。
- **语义树优先，视觉按需兜底**：90%+ 控件交互通过轻量化语义树（`ax_list_apps` + `ax_snapshot` + `ax_action`）完成；自绘 Canvas / 图形界面或视觉核验时，由 `ax_screenshot` 直接穿透遮挡捕获目标窗口并压缩返回原生 MCP `image` 块。
- **150ms 闭环自检**：每次 `ax_action` 执行后自动等待并回读元素属性、窗口标题与静态文本增量（`verified`、`changedFields`、`staticTextsDelta`），杜绝盲点。
- **Electron / Chromium 自动增强**：对 Chrome、VS Code、Slack、Obsidian、Notion 等应用自动激活 `AXEnhancedUserInterface`，暴露网页层控件。
- **双层安全防线**：MCP 层与 Swift 底层同时硬拦截终端模拟器、密码管理器、钥匙串与系统授权代理（`APP_BLOCKED`）；内置密码框禁写（`SECURE_FIELD_BLOCKED`）与先读树后操作防呆守卫（`SNAPSHOT_REQUIRED`）。

---

## 系统架构

```mermaid
flowchart LR
    A["AI Agent<br/>(Paseo / Antigravity / Claude Code / Codex / Gemini CLI / OpenCode)"]
    B["MCP Server<br/>node mcp/server.mjs<br/>(stdio JSON-RPC 2.0 · Read-Before-Act Guard · Blacklist)"]
    C["Native Swift CLI<br/>bin/ax-helper<br/>(cached at ~/.cache/paseo-ax-computer-use/ax-helper)"]
    D["macOS AXUIElement<br/>后台语义树读写 & 150ms 闭环校验"]
    E["macOS ScreenCaptureKit<br/>desktopIndependentWindow 遮挡窗口截屏"]

    A <-->|MCP stdio| B
    B -->|spawn / JSON| C
    C --> D
    C --> E
```

```text
+-----------------------------------------------------------------------+
|  AI Agent (Paseo Plugin Auto-Injection / Standalone MCP Clients)      |
+----------------------------------+------------------------------------+
                                   | stdio JSON-RPC 2.0
                                   v
+-----------------------------------------------------------------------+
|  MCP Server: node <pluginDir>/mcp/server.mjs                          |
|  - 5 Tools: ax_list_apps, ax_snapshot, ax_action, ax_screenshot,      |
|             ax_virtual_input                                          |
|  - Read-Before-Act & Screenshot-Before-Act Guards                     |
|  - Security Blacklist (APP_BLOCKED)                                   |
+----------------------------------+------------------------------------+
                                   | execFile + JSON stdout
                                   v
+-----------------------------------------------------------------------+
|  Native Swift CLI: <pluginDir>/bin/ax-helper                          |
|  (built via ./scripts/build-swift.sh, cached in ~/.cache/...)         |
|  - AXUIElement (Accessibility Tree, Background Actions, Verification) |
|  - ScreenCaptureKit (Occluded/Background Window Capture + JPEG/PNG)   |
+-----------------------------------------------------------------------+
```

---

## 环境要求

- **操作系统**：macOS（支持 Apple Silicon 与 Intel）
- **Swift 编译器**：Xcode Command Line Tools（`xcode-select --install`，提供 `swiftc`）
- **Node.js**：Node.js >= 18 与 `npm`
- **Paseo**：Paseo Daemon `>= 0.18.0`（若仅作独立 MCP 使用，则无需 Paseo）

---

## 一键安装与注册 (One-Click Installation)

在插件根目录执行：

```bash
# 1. 一键编译 Swift Helper、安装依赖、注册/重载 Paseo 插件并运行全套实机自检
./scripts/install.sh

# 2. 同时将 SKILL.md 软链到全局 Skills 目录 (~/.gemini/config/skills/paseo-ax-computer-use/SKILL.md)
./scripts/install.sh --install-skill
```

常用参数说明：

| 参数 | 说明 |
| :--- | :--- |
| `--force-rebuild` | 忽略 `~/.cache/paseo-ax-computer-use/ax-helper` 缓存，强制重新编译 Swift 二进制。 |
| `--install-skill` | 创建 `~/.gemini/config/skills/paseo-ax-computer-use/SKILL.md` 软链接。 |
| `--skip-self-test` | 跳过末尾的实机端到端自检（`scripts/self-test.mjs`），适合权限尚未授予前先完成安装。 |
| `--host <url>` | 指定远程或自定义 Paseo Daemon 地址（透传给 `paseo plugin` 命令）。 |

> [!TIP]
> 若 `~/.paseo/config.json` 中尚未开启插件支持，请确保包含 `"pluginsEnabled": true` 后再运行安装脚本。

---

## macOS 系统权限配置指南 (Permissions Setup)

本插件完全依赖 macOS 原生授权，**需要授予以下两项权限**：

### 1. 辅助功能 (Accessibility) — `ax_snapshot` 与 `ax_action` 必需

1. 打开 **系统设置 → 隐私与安全性 → 辅助功能**。
2. 点击左下角 `+` 或在列表中勾选 **Paseo**（若你在终端中直接运行 MCP / 调试脚本，同时勾选 **Terminal** / **iTerm2** / 对应的终端宿主进程）。

### 2. 屏幕录制 (Screen Recording) — `ax_screenshot` 必需

1. 打开 **系统设置 → 隐私与安全性 → 屏幕录制**。
2. 勾选 **Paseo**（以及运行自检或独立 MCP 的终端宿主进程）。
3. **重要**：勾选屏幕录制权限后，**必须完全退出并重启 Paseo（或对应终端进程）**，系统授权才会对新进程生效。

### 一键直达系统设置面板

```bash
# 打开「辅助功能」设置页
open "x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility"

# 打开「屏幕录制」设置页
open "x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture"
```

### 快速核验权限状态

```bash
./bin/ax-helper check-permissions
```

当输出中 `permissions.accessibility` 与 `permissions.screenRecording` 均为 `true` 时，权限即已就绪。

---

## MCP 工具与 CLI 接口速查

### 5 个标准 MCP 工具 (`mcp/server.mjs` & Paseo `defineAgentTool`)

| 工具名 | 必填参数 | 可选参数 | 说明 |
| :--- | :--- | :--- | :--- |
| `ax_list_apps` | 无 | `includeAccessory` | 列出运行中桌面应用（含 `pid`、`bundleId`、`windowCount`、`blocked`）。 |
| `ax_snapshot` | `pid` | `windowId`, `windowIndex`, `maxDepth`, `maxNodes`, `includeAll` | 读取后台窗口无障碍语义树，返回带 1-based `index` 的交互控件、`windowId`、`contentInteractiveCount` 与静态文本。 |
| `ax_action` | `pid`, `index`, `type` | `value`, `deltaX`, `deltaY`, `verifyDelayMs`, `windowId`, `windowIndex` | 执行后台语义动作（`press`, `set-value`, `scroll`, `scroll-to-visible`, `increment`, `decrement`, `confirm`, `cancel`, `show-menu`, `pick`, `focus-element`）并做 150ms 闭环校验。 |
| `ax_screenshot` | `pid` | `maxWidth`, `quality`, `format`, `windowId`, `windowIndex` | 后台穿透捕获目标窗口截图，返回 `windowId`、`windowFrame` 元数据与压缩图像。 |
| `ax_virtual_input` | `pid`, `type` | `windowId`, `windowIndex`, `x`, `y`, `toX`, `toY`, `coordinateSpace`, `key`, `modifiers`, `text`, `deltaX`, `deltaY`, `steps`, `showCursor`, `verifyImage`, `verifyDelayMs` | 自绘/稀疏 UI 视觉兜底：通过 `CGEvent.postToPid` 后台定向投递虚拟鼠标点击/拖拽/滚轮与快捷键/Unicode 文本输入（支持截图坐标自动换算、点击穿透虚拟光标提示与 `Esc`/晃鼠标急停），不移动物理鼠标。 |

### Swift CLI 子命令 (`bin/ax-helper`)

```bash
./bin/ax-helper check-permissions
./bin/ax-helper list-apps [--include-accessory]
./bin/ax-helper snapshot --pid <pid> [--window-id <wid>] [--window-index 0] [--max-depth 12] [--max-nodes 250] [--include-all] [--no-enhanced-ui]
./bin/ax-helper action --pid <pid> --index <N> --type <press|set-value|scroll|scroll-to-visible|increment|decrement|confirm|cancel|show-menu|pick|focus-element> [--value "..."] [--delta-x 0] [--delta-y 3] [--verify-delay-ms 150] [--window-id <wid>]
./bin/ax-helper screenshot --pid <pid> [--max-width 1280] [--quality 0.72] [--format jpeg|png] [--window-id <wid>] [--window-index 0] [--output /tmp/out.jpg] [--no-base64]
./bin/ax-helper virtual-input --pid <pid> --type <click|double_click|right_click|hover|drag|scroll|press_key|type_text> [--window-id <wid>] [--x 200 --y 150 --coordinate-space screenshot] [--key cmd+a] [--text "hello"] [--show-cursor] [--verify-image]
```

### 安全黑名单与自定义扩展

内置双层黑名单默认拦截常见终端（Terminal、iTerm2、Warp、Kitty、Alacritty、Ghostty、WezTerm、Hyper 等）、密码管理器与钥匙串（1Password、Bitwarden、Keychain Access、Passwords、KeePassXC 等）及系统授权代理（SecurityAgent、CoreAuthUI）。

可通过环境变量追加自定义黑名单（逗号分隔）：

```bash
export PASEO_AX_EXTRA_BLOCKED_BUNDLES="com.example.banking,com.example.wallet"
export PASEO_AX_EXTRA_BLOCKED_NAMES="alipay,corporate-vpn"
```

---

## 独立 MCP 接入配置 (Standalone MCP Registration)

在 **Paseo** 中安装本插件后，5 个 `ax_*` 工具（通过 Paseo `defineAgentTool` 桥接，并对 OpenCode 自动回退注入 `mcpServers`，零配置兼容 Antigravity / Codex / Claude Code / OpenCode）与操作规范会自动注入会话，无需额外配置。若要在独立外部 AI 客户端中复用标准 stdio MCP（`mcp/server.mjs`），请将下方 `<PLUGIN_DIR>` 替换为本仓库绝对路径（例如 `/Users/<your-user>/.local/share/paseo-plugins/paseo-ax-computer-use`）。

### Antigravity CLI (`~/.gemini/config/mcp_config.json`)

> 若使用独立 Antigravity Desktop，配置路径通常为 `~/.gemini/antigravity/mcp_config.json`。

```json
{
  "mcpServers": {
    "paseo-ax-computer-use": {
      "command": "node",
      "args": ["<PLUGIN_DIR>/mcp/server.mjs"]
    }
  }
}
```

### Claude Code

```bash
claude mcp add --transport stdio paseo-ax-computer-use -- node "<PLUGIN_DIR>/mcp/server.mjs"
```

或在 `.mcp.json` / `~/.claude.json` 中配置：

```json
{
  "mcpServers": {
    "paseo-ax-computer-use": {
      "command": "node",
      "args": ["<PLUGIN_DIR>/mcp/server.mjs"]
    }
  }
}
```

### Codex (`~/.codex/config.toml`)

```toml
[mcp_servers.paseo-ax-computer-use]
command = "node"
args = ["<PLUGIN_DIR>/mcp/server.mjs"]
```

### Gemini CLI (`~/.gemini/settings.json`)

```json
{
  "mcpServers": {
    "paseo-ax-computer-use": {
      "command": "node",
      "args": ["<PLUGIN_DIR>/mcp/server.mjs"]
    }
  }
}
```

### OpenCode (`opencode.json`)

```json
{
  "mcp": {
    "paseo-ax-computer-use": {
      "type": "local",
      "command": ["node", "<PLUGIN_DIR>/mcp/server.mjs"],
      "enabled": true
    }
  }
}
```

---

## 端到端实机提测与自检 (`self-test.mjs`)

项目自带零外部依赖的实机 QA 自检套件，全程在后台执行：**不会切换你当前的前台应用，不会移动物理鼠标，并在 `finally` 中自动关闭测试临时窗口、清理临时文件**。

```bash
# 运行完整实机自检
npm run self-test
# 或直接执行
node scripts/self-test.mjs

# 导出结构化 JSON 提测报告
node scripts/self-test.mjs --json /tmp/paseo-ax-selftest-report.json
```

### 自检用例清单 (TC-01 ~ TC-10)

| 编号 | 测试项 | 验证要点 |
| :--- | :--- | :--- |
| **TC-01** | 环境与二进制缓存 | 校验 macOS、`swiftc`、`bin/ax-helper` 可执行性及 `~/.cache/paseo-ax-computer-use/ax-helper` SHA256 一致性。 |
| **TC-02** | macOS 系统权限 | 调用 `ax-helper check-permissions`，验证 `accessibility === true` 且 `screenRecording === true`（缺失时输出精准修复命令）。 |
| **TC-03** | 应用发现 (`list-apps`) | 调用 `ax-helper list-apps`，验证返回完整应用列表结构（`name`, `bundleId`, `pid`, `isActive`, `blocked`）。 |
| **TC-04** | 安全黑名单 (Swift 层) | 通过 `PASEO_AX_EXTRA_BLOCKED_BUNDLES=com.apple.finder`（及当前运行中的内置黑名单应用）验证 `snapshot`、`action`、`screenshot` 全部返回 `APP_BLOCKED`。 |
| **TC-05** | 后台窗口生命周期与语义树 | 通过 `open -g -a TextEdit <tmpfile>` 后台打开多行临时文档，验证前台焦点未变化，`snapshot` 成功检出可写 `AXTextArea` 与 `AXScrollArea`，且 `focusPreserved && mousePreserved`。 |
| **TC-06** | 后台动作 + 150ms 闭环校验 | 后台测试 TextEdit `set-value`（校验 `verified === true` 与 `changedFields` 包含 `"value"`）、纵向与纯横向 `scroll` 滚动，并后台启动 Calculator 测试 `press`（校验 `ok`、`focusPreserved`、`mousePreserved`）。 |
| **TC-07** | 后台 / 遮挡窗口截屏 | 对后台被遮挡的 TextEdit 窗口执行 `ax-helper screenshot`，校验 `mimeType === "image/jpeg"`、`width <= 800`、`bytes > 1000`、JPEG 魔数 `FF D8 FF` 以及零焦点/鼠标干扰。 |
| **TC-08** | MCP Stdio JSON-RPC 端到端 | 拉起 `node mcp/server.mjs`，走完 `initialize` → `tools/list`（精确 5 工具）→ `ax_list_apps` → `SNAPSHOT_REQUIRED` / `SCREENSHOT_REQUIRED`（含跨窗口隔离）守卫 → `ax_snapshot` → `ax_action` → `ax_screenshot`（文本+有效 JPEG image 块）→ `ax_virtual_input` → 黑名单拦截 `APP_BLOCKED`。 |
| **TC-09** | Paseo 插件健康度 | 运行 `npm run typecheck` 通过，并校验 `paseo plugin ls --json` 中 `paseo-ax-computer-use` 状态为 `running` 且无错误。 |
| **TC-10** | 虚拟指针、键盘与叠层回归 | 校验 `virtual-input` 后台点击（`coordinateSpace=screenshot` + `windowId` 对齐）、`type_text`（含 CRLF 与跨 16-unit UTF-16 代理对 Emoji）、`press_key`（含 `plus`）、屏幕上实窗 `--show-cursor` 防 SIGSEGV 回归、`verified` 语义及黑名单 `APP_BLOCKED`。 |
