# Paseo AX Computer Use

Paseo AX Computer Use lets Paseo agents inspect and operate macOS desktop applications in the background without stealing foreground window focus or moving the mouse cursor. It exposes four MCP tools (`ax_list_apps`, `ax_snapshot`, `ax_action`, and `ax_screenshot`) backed by a local Swift helper binary and supplies operating guidelines so agents rely on semantic accessibility trees first and screenshots only when needed.

## How it works

The plugin runs a local stdio MCP server (`mcp/server.mjs`) that delegates to a compiled Swift CLI (`bin/ax-helper`) built against macOS `AXUIElement` and `ScreenCaptureKit`:

1. **Discovery and semantic snapshots**: `ax_list_apps` enumerates running desktop applications with window counts and security status. `ax_snapshot` walks a target process's Accessibility tree and returns indexed interactive elements (`role`, `title`, `description`, `label`, `value`, `settableValue`, `actions`, `frame`) plus static text. For Electron and Chromium-based applications, the helper can enable `AXEnhancedUserInterface` automatically when needed to expose web content controls.
2. **Non-intrusive actions with closed-loop verification**: `ax_action` executes semantic actions (`press`, `set-value`, `scroll`, `scroll-to-visible`, `increment`, `decrement`, `confirm`, `cancel`, `show-menu`, `pick`, `focus-element`) directly on the target `AXUIElement`. After waiting briefly (default 150 ms), it re-reads element and window state and reports `verified`, `changedFields`, `staticTextsDelta`, `focusPreserved`, and `mousePreserved`.
3. **Background window screenshots**: When an application renders custom canvas content or visual inspection is needed, `ax_screenshot` uses `ScreenCaptureKit` (`desktopIndependentWindow`) to capture the target window directly even when occluded behind other windows, returning a resized JPEG or PNG image block.

## Setup and requirements

- **Operating system**: macOS with Xcode Command Line Tools (`swiftc`) available to compile the native Swift helper.
- **Paseo daemon**: version `>= 0.20.2` with plugins enabled in `~/.paseo/config.json`.
- **Accessibility permission**: open System Settings -> Privacy & Security -> Accessibility and enable Paseo (or the terminal running the Paseo daemon). Required for `ax_snapshot` and `ax_action`.
- **Screen Recording permission**: open System Settings -> Privacy & Security -> Screen Recording, enable Paseo (or the terminal running the daemon), and restart the host process. Required for `ax_screenshot`.

## Capabilities, privacy, and limits

- **Automatic agent integration**: Paseo automatically injects the four `ax_*` MCP tools and the operating rules from `SKILL.md` into agent sessions.
- **Read-before-act guard**: the MCP server rejects `ax_action` calls for a process ID until `ax_snapshot` has been called for that process in the current session (`SNAPSHOT_REQUIRED`).
- **Defense-in-depth security blacklist**: both the MCP server and the Swift binary block terminal emulators (Terminal, iTerm2, Warp, Kitty, Alacritty, Ghostty, WezTerm, Hyper, and others), password managers and keychains (1Password, Bitwarden, Keychain Access, Passwords, KeePassXC, and others), and macOS authentication agents (SecurityAgent, CoreAuthUI). Writing to `AXSecureTextField` password inputs is blocked (`SECURE_FIELD_BLOCKED`). Additional apps can be blocked via the `PASEO_AX_EXTRA_BLOCKED_BUNDLES` and `PASEO_AX_EXTRA_BLOCKED_NAMES` environment variables.
- **Data handling and privacy**: all accessibility queries, UI actions, and window captures execute locally on the host Mac. The plugin does not send telemetry or upload images to external services; snapshots and screenshots are returned only to the active Paseo agent session. The Swift binary is compiled locally and cached under `~/.cache/paseo-ax-computer-use/ax-helper`.
- **Known limits**: macOS only. Applications that do not expose Accessibility nodes (such as pure OpenGL/Metal games or custom-drawn canvases) have limited semantic tree coverage and require `ax_screenshot` for inspection. Minimized windows may not produce live frames in `ScreenCaptureKit` until unminimized.
