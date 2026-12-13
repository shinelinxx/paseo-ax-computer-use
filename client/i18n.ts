import * as pluginClient from "@getpaseo/plugin/client";
import type { PluginText } from "@getpaseo/plugin/client";

const en = {
  nav: {
    settingsTitle: "AX Computer Use",
    commandTitle: "AX Computer Use: Settings & Diagnostics",
  },
  diagnostics: {
    sectionTitle: "Runtime & Permission Diagnostics",
    binaryLabel: "Swift Helper Binary (ax-helper)",
    binaryChecking: "Checking binary status...",
    binaryFailed: "Diagnostics RPC failed",
    axPermissionLabel: "macOS Accessibility Permission",
    axPermissionHint: "Required for ax_snapshot and ax_action background UI tree control.",
    srPermissionLabel: "macOS Screen Recording Permission",
    srPermissionHint: "Required for ax_screenshot background window capture (ScreenCaptureKit).",
    detectedAppsLabel: "Detected Applications",
    detectedAppsWaiting: "Waiting for diagnostics...",
    detectedAppsFrontmost: "{{os}} · Frontmost: {{app}}",
    detectedAppsCount: "{{visible}} visible / {{blocked}} blocked",
    mcpServerLabel: "MCP Server Script",
    hintNonMacOS: "AX Computer Use requires macOS (Darwin).",
    hintBinaryMissing:
      "Swift helper binary is missing or not executable. Click Rebuild Binary to compile native/ax-helper.swift.",
    hintAxDenied:
      "Enable Accessibility for Paseo (or your host terminal) in System Settings -> Privacy & Security -> Accessibility.",
    hintSrDenied:
      "Enable Screen Recording for Paseo (or your host terminal) in System Settings -> Privacy & Security -> Screen Recording, then restart Paseo.",
    rpcError: "Failed to query daemon diagnostics RPC.",
    recheckLabel: "Re-check Permissions & Status",
    recheckHint: "Run check-permissions and list-apps against the local daemon host.",
    recheckAction: "Re-check",
    recheckBusy: "Checking...",
    rebuildLabel: "Rebuild Swift Binary",
    rebuildHint: "Recompile native/ax-helper.swift via scripts/build-swift.sh --force.",
    rebuildAction: "Rebuild Binary",
    rebuildBusy: "Building...",
    rebuildSucceeded: "Rebuild succeeded",
    rebuildFailed: "Rebuild failed",
    rebuildRpcError: "Rebuild RPC failed or timed out.",
  },
  badge: {
    checking: "Checking",
    error: "Error",
    unknown: "Unknown",
    ready: "Ready",
    missing: "Missing",
    granted: "Granted",
    notGranted: "Not Granted",
  },
  settings: {
    fallbackSectionTitle: "AX Computer Use Settings",
    loading: "Loading host settings...",
    invalidLabel: "Saved settings are invalid",
    loadErrorLabel: "Unable to load host settings",
    invalidHint: "Reset to default settings to restore AX Computer Use configuration.",
    resetDefaults: "Reset defaults",
    retry: "Retry",
    injectionSectionTitle: "MCP Injection & Discipline",
    enabledLabel: "Enable AX Computer Use",
    enabledHint: "Master switch for injecting the ax_* tools into Paseo agent sessions.",
    injectAllLabel: "Inject into All Interactive Agents",
    injectAllHint:
      "Register ax_list_apps, ax_snapshot, ax_action, ax_screenshot, and ax_virtual_input on interactive Paseo agents (Antigravity, Codex, Claude, OpenCode) on open.",
    appendPromptLabel: "Append Operating Rules to System Prompt",
    appendPromptHint:
      "Remind agents to follow read-before-act, semantic-first, visual fallback, and security blocklist rules.",
    requireSnapshotLabel: "Require Snapshot Before Action",
    requireSnapshotHint:
      "Reject ax_action until ax_snapshot(pid) has been called within the last 120 seconds.",
    requireScreenshotLabel: "Require Screenshot Before Virtual Pointer",
    requireScreenshotHint:
      "Reject coordinate-based ax_virtual_input actions until ax_screenshot(pid) has been captured within 120 seconds.",
    showVirtualCursorLabel: "Show Virtual Cursor Overlay",
    showVirtualCursorHint:
      "Render a click-through floating virtual pointer & click ripple on visible windows during ax_virtual_input (never moves physical mouse).",
    blocklistSectionTitle: "Security Blocklist",
    extraBundlesLabel: "Extra Blocked Bundle IDs",
    extraBundlesHint:
      "Comma-separated macOS bundle IDs added on top of built-in terminal/password-manager protection.",
    extraBundlesPlaceholder: "e.g. com.example.banking, com.example.vault",
    extraNamesLabel: "Extra Blocked App Name Keywords",
    extraNamesHint: "Comma-separated case-insensitive keywords matched against application names.",
    extraNamesPlaceholder: "e.g. Banking, Authenticator",
    defaultsSectionTitle: "Capture & Verification Defaults",
    maxWidthLabel: "Default Screenshot Max Width (px)",
    maxWidthHint: "Integer between 320 and 2560 (default 1280).",
    maxWidthError: "Enter an integer between 320 and 2560.",
    jpegQualityLabel: "Default JPEG Quality",
    jpegQualityHint: "Number between 0.2 and 1.0 (default 0.72).",
    jpegQualityError: "Enter a number between 0.2 and 1.0.",
    verifyDelayLabel: "Post-Action Verify Delay (ms)",
    verifyDelayHint:
      "Integer between 0 and 3000 ms before reading post-action AX state (default 150).",
    verifyDelayError: "Enter an integer between 0 and 3000.",
    saveLabel: "Save Settings",
    saveHint: "Changes apply immediately for live sessions and on next agent open.",
    saveAction: "Save",
    savingAction: "Saving...",
    conflictError: "Settings changed in another client. Reload before editing.",
    discardLabel: "Discard Unsaved Changes",
    discardAction: "Discard",
  },
} as const;

type WidenedResource<T> = {
  [S in keyof T]: {
    [K in keyof T[S]]: string;
  };
};

const zhCN: WidenedResource<typeof en> = {
  nav: {
    settingsTitle: "AX 后台电脑操控",
    commandTitle: "AX 后台电脑操控：设置与诊断",
  },
  diagnostics: {
    sectionTitle: "运行状态与权限诊断",
    binaryLabel: "Swift 原生执行器 (ax-helper)",
    binaryChecking: "正在检测二进制状态...",
    binaryFailed: "诊断 RPC 调用失败",
    axPermissionLabel: "macOS 辅助功能权限",
    axPermissionHint: "ax_snapshot 与 ax_action 后台读写无障碍树必需。",
    srPermissionLabel: "macOS 屏幕录制权限",
    srPermissionHint: "ax_screenshot 后台穿透窗口截屏（ScreenCaptureKit）必需。",
    detectedAppsLabel: "已发现应用",
    detectedAppsWaiting: "等待诊断结果...",
    detectedAppsFrontmost: "{{os}} · 当前前台：{{app}}",
    detectedAppsCount: "{{visible}} 个可操控 / {{blocked}} 个已拦截",
    mcpServerLabel: "独立 MCP Server 脚本",
    hintNonMacOS: "AX 后台电脑操控插件仅支持 macOS（Darwin）系统。",
    hintBinaryMissing:
      "Swift 原生执行器缺失或无执行权限，请点击「重新编译」编译 native/ax-helper.swift。",
    hintAxDenied:
      "请前往「系统设置 → 隐私与安全性 → 辅助功能」勾选 Paseo（或当前终端）后重试。",
    hintSrDenied:
      "请前往「系统设置 → 隐私与安全性 → 屏幕录制」勾选 Paseo（或当前终端）并重启 Paseo。",
    rpcError: "无法请求守护进程诊断 RPC。",
    recheckLabel: "重新检测权限与状态",
    recheckHint: "在当前主机上重新执行 check-permissions 与 list-apps。",
    recheckAction: "重新检测",
    recheckBusy: "检测中...",
    rebuildLabel: "重新编译 Swift 二进制",
    rebuildHint: "执行 scripts/build-swift.sh --force 重新编译 native/ax-helper.swift。",
    rebuildAction: "重新编译",
    rebuildBusy: "编译中...",
    rebuildSucceeded: "编译成功",
    rebuildFailed: "编译失败",
    rebuildRpcError: "重新编译 RPC 失败或超时。",
  },
  badge: {
    checking: "检测中",
    error: "异常",
    unknown: "未知",
    ready: "就绪",
    missing: "缺失",
    granted: "已授权",
    notGranted: "未授权",
  },
  settings: {
    fallbackSectionTitle: "AX 后台电脑操控设置",
    loading: "正在加载主机设置...",
    invalidLabel: "已保存的设置格式无效",
    loadErrorLabel: "无法加载主机设置",
    invalidHint: "重置为默认配置以恢复 AX 后台电脑操控插件设置。",
    resetDefaults: "恢复默认",
    retry: "重试",
    injectionSectionTitle: "工具注入与操作纪律",
    enabledLabel: "启用 AX 后台电脑操控",
    enabledHint: "控制是否向 Paseo Agent 会话注入 ax_* 后台操控工具的总开关。",
    injectAllLabel: "自动注入所有交互式 Agent",
    injectAllHint:
      "在会话打开时自动为 Antigravity、Codex、Claude、OpenCode 等交互式 Agent 挂载 5 个 ax_* 工具。",
    appendPromptLabel: "自动追加操作规范到系统提示词",
    appendPromptHint:
      "提醒 Agent 遵循先读树后操作、语义优先、自绘视觉兜底与安全黑名单红线。",
    requireSnapshotLabel: "操作前强制先读无障碍树",
    requireSnapshotHint: "要求 120 秒内先调用 ax_snapshot(pid)，否则拒绝执行 ax_action。",
    requireScreenshotLabel: "虚拟鼠标点击前强制先截屏",
    requireScreenshotHint:
      "要求 120 秒内先调用 ax_screenshot(pid)，否则拒绝坐标类 ax_virtual_input 操作。",
    showVirtualCursorLabel: "显示悬浮虚拟光标提示 (Overlay)",
    showVirtualCursorHint:
      "在可见窗口执行 ax_virtual_input 时显示点击穿透的虚拟指针与点击涟漪（绝不移动物理鼠标）。",
    blocklistSectionTitle: "安全黑名单",
    extraBundlesLabel: "追加拦截的 Bundle ID",
    extraBundlesHint: "逗号分隔的 macOS Bundle ID，在内置终端与密码管理器黑名单基础上额外拦截。",
    extraBundlesPlaceholder: "例如 com.example.banking, com.example.vault",
    extraNamesLabel: "追加拦截的应用名称关键词",
    extraNamesHint: "逗号分隔的应用名称关键词（不区分大小写）。",
    extraNamesPlaceholder: "例如 银行, Authenticator",
    defaultsSectionTitle: "截屏与校验默认参数",
    maxWidthLabel: "默认截屏最大宽度 (px)",
    maxWidthHint: "320 到 2560 之间的整数（默认 1280）。",
    maxWidthError: "请输入 320 到 2560 之间的整数。",
    jpegQualityLabel: "默认 JPEG 压缩质量",
    jpegQualityHint: "0.2 到 1.0 之间的数值（默认 0.72）。",
    jpegQualityError: "请输入 0.2 到 1.0 之间的数值。",
    verifyDelayLabel: "动作后闭环校验等待时间 (ms)",
    verifyDelayHint: "0 到 3000 之间的整数毫秒，用于等待界面刷新后回读状态（默认 150）。",
    verifyDelayError: "请输入 0 到 3000 之间的整数。",
    saveLabel: "保存设置",
    saveHint: "保存后对实时会话立即生效，并在下次打开 Agent 时同步。",
    saveAction: "保存",
    savingAction: "保存中...",
    conflictError: "设置已在其他客户端被修改，请先重新加载再编辑。",
    discardLabel: "放弃未保存的修改",
    discardAction: "放弃",
  },
};

type MessagesResource = typeof en;

type JoinKey<K, P> = K extends string
  ? P extends string
    ? `${K}.${P}`
    : never
  : never;

export type AxMessageKey = {
  [Section in keyof MessagesResource]: JoinKey<Section, keyof MessagesResource[Section]>;
}[keyof MessagesResource];

const nativeMessages =
  typeof pluginClient.defineTranslations === "function"
    ? pluginClient.defineTranslations({
        resources: {
          en,
          zh: zhCN,
          "zh-CN": zhCN,
        },
      })
    : null;

function lookupFallback(locale: string, key: AxMessageKey, params?: Record<string, string | number>): string {
  const dict = locale.toLowerCase().startsWith("zh") ? zhCN : en;
  const [section, field] = key.split(".") as [keyof MessagesResource, string];
  const group = dict[section] as Record<string, string>;
  let text = group?.[field] ?? (en[section] as Record<string, string>)?.[field] ?? key;
  if (params) {
    for (const [name, value] of Object.entries(params)) {
      text = text.replaceAll(`{{${name}}}`, String(value));
    }
  }
  return text;
}

function detectFallbackLocale(explicitLocale?: string): string {
  if (explicitLocale) return explicitLocale;
  try {
    return Intl.DateTimeFormat().resolvedOptions().locale || "en";
  } catch {
    return "en";
  }
}

export function axPluginText(key: AxMessageKey, fallbackLocale?: string): PluginText {
  if (nativeMessages) {
    return nativeMessages.message(key as never);
  }
  return lookupFallback(detectFallbackLocale(fallbackLocale), key);
}

export function useAxTranslation() {
  if (nativeMessages && typeof pluginClient.useTranslation === "function") {
    const { locale, t } = pluginClient.useTranslation(nativeMessages);
    return {
      locale,
      t: (key: AxMessageKey, params?: Record<string, string | number>) =>
        params ? (t as (k: string, o?: Record<string, string | number>) => string)(key, params) : (t as (k: string) => string)(key),
    };
  }
  const locale = detectFallbackLocale();
  return {
    locale,
    t: (key: AxMessageKey, params?: Record<string, string | number>) => lookupFallback(locale, key, params),
  };
}
