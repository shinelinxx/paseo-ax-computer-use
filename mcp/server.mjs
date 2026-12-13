#!/usr/bin/env node
import { execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";

const PLUGIN_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SNAPSHOT_TTL_MS = 120_000;
const APP_CACHE_TTL_MS = 10_000;
const MAX_SNAPSHOT_ENTRIES = 500;

const DEFAULT_BLOCKED_BUNDLE_IDS = new Set([
  // Terminals & Shells
  "com.apple.terminal",
  "com.googlecode.iterm2",
  "dev.warp.warp-stable",
  "dev.warp.warp-preview",
  "net.kovidgoyal.kitty",
  "org.alacritty",
  "io.alacritty",
  "com.mitchellh.ghostty",
  "com.github.wez.wezterm",
  "co.zeit.hyper",
  "com.panic.prompt",
  "com.termius-dmg.mac",
  "com.termius.mac",
  "com.tabby.tabby",
  "org.tabby",
  "com.raphaelamorim.rio",
  "dev.commandline.waveterm",
  // Password Managers & Keychains
  "com.1password.1password",
  "com.agilebits.onepassword7",
  "com.agilebits.onepassword-osx",
  "com.bitwarden.desktop",
  "com.apple.keychainaccess",
  "com.apple.passwords",
  "org.keepassxc.keepassxc",
  "com.dashlane.dashlane",
  "com.lastpass.lastpass",
  "com.enpass.enpass",
  "com.nordpass.macos",
  "com.roboform.mac",
  "com.keepersecurity.passwordmanager",
  "me.proton.pass.electron",
  "com.protonpass.mac",
  "com.strongboxsafe.strongbox",
  // System Auth / Security Agents
  "com.apple.securityagent",
  "com.apple.localauthentication.uiagent",
  "com.apple.coreauthui",
  "com.apple.loginwindow",
  "com.apple.usernotificationcenter",
  "com.apple.authorizationhost",
  "com.apple.authkitui",
]);

const DEFAULT_BLOCKED_EXACT_NAMES = new Set([
  "warp",
  "kitty",
  "终端",
  "密码",
  "passwords",
]);

const DEFAULT_BLOCKED_NAME_KEYWORDS = [
  "1password",
  "bitwarden",
  "keepass",
  "keychain access",
  "钥匙串访问",
  "lastpass",
  "dashlane",
  "nordpass",
  "enpass",
  "proton pass",
  "strongbox",
  "terminal",
  "iterm",
  "ghostty",
  "alacritty",
  "wezterm",
  "securityagent",
];

function parseEnvList(raw) {
  if (!raw) return [];
  return raw
    .split(/[,\r\n]+/)
    .map((item) => item.trim().toLowerCase())
    .filter(Boolean);
}

function parseIntEnv(name, fallback, min, max) {
  const raw = process.env[name];
  if (!raw) return fallback;
  const parsed = Number.parseInt(raw, 10);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.min(Math.max(parsed, min), max);
}

function parseFloatEnv(name, fallback, min, max) {
  const raw = process.env[name];
  if (!raw) return fallback;
  const parsed = Number.parseFloat(raw);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.min(Math.max(parsed, min), max);
}

const EXTRA_BLOCKED_BUNDLES = new Set(parseEnvList(process.env.PASEO_AX_EXTRA_BLOCKED_BUNDLES));
const EXTRA_BLOCKED_NAMES = parseEnvList(process.env.PASEO_AX_EXTRA_BLOCKED_NAMES);
const NORMALIZED_HELPER_ENV = {
  ...process.env,
  ...(EXTRA_BLOCKED_BUNDLES.size > 0
    ? { PASEO_AX_EXTRA_BLOCKED_BUNDLES: Array.from(EXTRA_BLOCKED_BUNDLES).join(",") }
    : {}),
  ...(EXTRA_BLOCKED_NAMES.length > 0
    ? { PASEO_AX_EXTRA_BLOCKED_NAMES: EXTRA_BLOCKED_NAMES.join(",") }
    : {}),
};
const REQUIRE_SNAPSHOT = (process.env.PASEO_AX_REQUIRE_SNAPSHOT ?? "true").trim().toLowerCase() !== "false";
const REQUIRE_SCREENSHOT = (process.env.PASEO_AX_REQUIRE_SCREENSHOT ?? "true").trim().toLowerCase() !== "false";
const DEFAULT_SHOW_VIRTUAL_CURSOR = (process.env.PASEO_AX_SHOW_VIRTUAL_CURSOR ?? "true").trim().toLowerCase() !== "false";
const DEFAULT_MAX_WIDTH = parseIntEnv("PASEO_AX_MAX_WIDTH", 1280, 320, 2560);
const DEFAULT_JPEG_QUALITY = parseFloatEnv("PASEO_AX_JPEG_QUALITY", 0.72, 0.2, 1.0);
const DEFAULT_VERIFY_DELAY_MS = parseIntEnv("PASEO_AX_VERIFY_DELAY_MS", 150, 0, 3000);

const VIRTUAL_POINTER_TYPES = new Set([
  "click",
  "double_click",
  "right_click",
  "hover",
  "drag",
  "scroll",
]);

/** @type {Map<string, { timestampMs: number, snapshotId: string | null, interactiveCount: number, windowIndex: number, windowId: number | null }>} */
const lastSnapshotByKey = new Map();

/** @type {Map<string, { timestampMs: number, windowId: number | null, windowIndex: number | null, width: number, height: number }>} */
const lastScreenshotByKey = new Map();

/** @type {{ updatedAt: number, byPid: Map<number, { pid: number, name: string, bundleId: string }> }} */
const appCache = {
  updatedAt: 0,
  byPid: new Map(),
};

/** @type {Set<import("node:child_process").ChildProcess>} */
const activeChildren = new Set();

/** @type {string | null} */
let cachedBinPath = null;

function pruneExpiredSnapshots(now = Date.now()) {
  for (const [key, entry] of lastSnapshotByKey.entries()) {
    if (now - entry.timestampMs > SNAPSHOT_TTL_MS) {
      lastSnapshotByKey.delete(key);
    }
  }
  for (const [key, entry] of lastScreenshotByKey.entries()) {
    if (now - entry.timestampMs > SNAPSHOT_TTL_MS) {
      lastScreenshotByKey.delete(key);
    }
  }
  if (lastSnapshotByKey.size > MAX_SNAPSHOT_ENTRIES) {
    const excess = lastSnapshotByKey.size - MAX_SNAPSHOT_ENTRIES;
    let removed = 0;
    for (const key of lastSnapshotByKey.keys()) {
      lastSnapshotByKey.delete(key);
      removed += 1;
      if (removed >= excess) break;
    }
  }
  if (lastScreenshotByKey.size > MAX_SNAPSHOT_ENTRIES) {
    const excess = lastScreenshotByKey.size - MAX_SNAPSHOT_ENTRIES;
    let removed = 0;
    for (const key of lastScreenshotByKey.keys()) {
      lastScreenshotByKey.delete(key);
      removed += 1;
      if (removed >= excess) break;
    }
  }
}

function isExecutableFile(filePath) {
  try {
    fs.accessSync(filePath, fs.constants.X_OK);
    return fs.statSync(filePath).isFile();
  } catch {
    return false;
  }
}

function resolveAxHelperBinary() {
  if (cachedBinPath) {
    return cachedBinPath;
  }
  const candidates = [];
  const envBin = process.env.PASEO_AX_HELPER_BIN?.trim();
  if (envBin) {
    candidates.push(path.resolve(envBin));
  }
  candidates.push(path.join(PLUGIN_DIR, "bin", "ax-helper"));
  candidates.push(path.join(os.homedir(), ".cache", "paseo-ax-computer-use", "ax-helper"));

  for (const candidate of candidates) {
    if (isExecutableFile(candidate)) {
      cachedBinPath = candidate;
      return candidate;
    }
  }
  return null;
}

function getJsBlockedReason(name, bundleId) {
  const cleanBundle = (bundleId ?? "").trim();
  const cleanName = (name ?? "").trim();
  const lowerBundle = cleanBundle.toLowerCase();
  const lowerName = cleanName.toLowerCase();

  if (lowerBundle && DEFAULT_BLOCKED_BUNDLE_IDS.has(lowerBundle)) {
    return `Sensitive app blocked by default security policy (bundleId: ${cleanBundle})`;
  }
  if (lowerBundle && EXTRA_BLOCKED_BUNDLES.has(lowerBundle)) {
    return `App blocked by PASEO_AX_EXTRA_BLOCKED_BUNDLES (bundleId: ${cleanBundle})`;
  }
  if (lowerName && DEFAULT_BLOCKED_EXACT_NAMES.has(lowerName)) {
    return `Sensitive app blocked by default security policy (matched app name: ${lowerName})`;
  }
  for (const kw of DEFAULT_BLOCKED_NAME_KEYWORDS) {
    if (lowerName.includes(kw)) {
      return `Sensitive app blocked by default security policy (matched keyword: ${kw})`;
    }
  }
  for (const kw of EXTRA_BLOCKED_NAMES) {
    if (lowerName.includes(kw)) {
      return `App blocked by PASEO_AX_EXTRA_BLOCKED_NAMES (matched keyword: ${kw})`;
    }
  }
  return null;
}

function jsonTextResult(payload, isError = false) {
  return {
    ...(isError ? { isError: true } : {}),
    content: [{ type: "text", text: JSON.stringify(payload, null, 2) }],
  };
}

function parseJsonWithFallback(raw) {
  const trimmed = (raw ?? "").trim();
  if (!trimmed) return null;
  try {
    return JSON.parse(trimmed);
  } catch {
    const lines = trimmed.split(/\r?\n/).filter(Boolean);
    for (let i = lines.length - 1; i >= 0; i -= 1) {
      try {
        return JSON.parse(lines[i]);
      } catch {
        // continue
      }
    }
    return null;
  }
}

function execHelper(args, timeoutMs = 20_000) {
  if (args.some((arg) => arg.includes("\0"))) {
    return Promise.resolve({
      ok: false,
      errorCode: "INVALID_ARGUMENTS",
      message: "Arguments must not contain NUL bytes (\\0).",
    });
  }

  return new Promise((resolve) => {
    const binPath = resolveAxHelperBinary();
    if (!binPath) {
      resolve({
        ok: false,
        errorCode: "BINARY_NOT_FOUND",
        message: "ax-helper binary not found or not executable. Run ./scripts/build-swift.sh (or click Rebuild Binary in Paseo Settings).",
      });
      return;
    }

    try {
      const child = execFile(
        binPath,
        args,
        {
          cwd: PLUGIN_DIR,
          env: NORMALIZED_HELPER_ENV,
          timeout: timeoutMs,
          maxBuffer: 32 * 1024 * 1024,
        },
        (error, stdout, stderr) => {
          activeChildren.delete(child);
          const errSignal = error?.signal ?? null;
          const wasKilled = Boolean(error?.killed);
          if (error?.code === "ENOENT" || error?.code === "EACCES") {
            cachedBinPath = null;
          }
          const parsed = parseJsonWithFallback(stdout);
          if (parsed && (!errSignal || parsed.ok === false)) {
            resolve(parsed);
            return;
          }
          let errorCode = error ? "HELPER_EXEC_FAILED" : "INVALID_HELPER_OUTPUT";
          if (error?.code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER") {
            errorCode = "OUTPUT_TOO_LARGE";
          } else if (wasKilled) {
            errorCode = "HELPER_TIMEOUT";
          } else if (errSignal) {
            errorCode = "HELPER_CRASHED";
          }
          const details = [
            errSignal && !wasKilled ? `signal=${errSignal}` : "",
            error?.message,
            (stderr ?? "").trim(),
          ]
            .filter(Boolean)
            .join(" | ");
          resolve({
            ok: false,
            errorCode,
            message: details || "ax-helper produced empty or non-JSON output.",
          });
        },
      );
      activeChildren.add(child);
    } catch (err) {
      resolve({
        ok: false,
        errorCode: "INVALID_ARGUMENTS",
        message: err instanceof Error ? err.message : String(err),
      });
    }
  });
}

function updateAppCacheFromList(apps) {
  appCache.byPid.clear();
  for (const app of apps) {
    if (typeof app.pid !== "number") continue;
    appCache.byPid.set(app.pid, {
      pid: app.pid,
      name: app.name ?? "",
      bundleId: app.bundleId ?? "",
    });
  }
  appCache.updatedAt = Date.now();
}

function applySecurityTagsToApps(apps) {
  return apps.map((app) => {
    const jsReason = getJsBlockedReason(app.name, app.bundleId);
    const blocked = Boolean(app.blocked || jsReason);
    const blockedReason = app.blockedReason ?? jsReason ?? null;
    return {
      ...app,
      blocked,
      blockedReason,
    };
  });
}

/**
 * Fast-path in-memory security check on warm appCache only (zero extra process spawns).
 * Native ax-helper enforces the exact same policy authoritatively in O(1) via requireTargetApp().
 */
function checkWarmPidSecurityPolicy(pid) {
  const cached = appCache.byPid.get(pid);
  if (!cached || Date.now() - appCache.updatedAt > APP_CACHE_TTL_MS) {
    return { blocked: false, reason: null, appName: null, bundleId: null };
  }
  const reason = getJsBlockedReason(cached.name, cached.bundleId);
  return reason
    ? { blocked: true, reason, appName: cached.name, bundleId: cached.bundleId }
    : { blocked: false, reason: null, appName: cached.name, bundleId: cached.bundleId };
}

const server = new McpServer({
  name: "ax-computer-use",
  version: "0.1.0",
});

server.registerTool(
  "ax_list_apps",
  {
    description:
      "List running macOS applications with PID, bundle ID, window count, and security blocklist status. Call this first to discover target PIDs.",
    inputSchema: {
      includeAccessory: z
        .boolean()
        .optional()
        .describe("Include accessory/menu-bar apps in addition to regular desktop apps."),
    },
  },
  async ({ includeAccessory }) => {
    const args = ["list-apps"];
    if (includeAccessory) {
      args.push("--include-accessory");
    }
    const res = await execHelper(args, 15_000);
    if (!res?.ok) {
      return jsonTextResult(res, true);
    }

    const taggedApps = Array.isArray(res.apps) ? applySecurityTagsToApps(res.apps) : [];
    updateAppCacheFromList(taggedApps);

    const payload = {
      ...res,
      count: taggedApps.length,
      apps: taggedApps,
    };
    return jsonTextResult(payload, false);
  },
);

server.registerTool(
  "ax_snapshot",
  {
    description:
      "Capture a semantic Accessibility UI tree snapshot of a background macOS application window by PID without stealing mouse or focus. Returns 1-based interactive element indices for ax_action.",
    inputSchema: {
      pid: z.number().int().positive().describe("Target application PID from ax_list_apps."),
      windowId: z.number().int().positive().optional().describe("Optional stable CGWindowID to target."),
      windowIndex: z.number().int().min(0).optional().describe("0-based window index (default 0)."),
      maxDepth: z.number().int().min(1).max(30).optional().describe("Max AX tree depth (default 12)."),
      maxNodes: z.number().int().min(1).max(1500).optional().describe("Max returned nodes (default 250)."),
      includeAll: z
        .boolean()
        .optional()
        .describe("Include non-interactive structural nodes in addition to interactive controls."),
    },
  },
  async ({ pid, windowId, windowIndex, maxDepth, maxNodes, includeAll }) => {
    const sec = checkWarmPidSecurityPolicy(pid);
    if (sec.blocked) {
      return jsonTextResult(
        {
          ok: false,
          command: "snapshot",
          errorCode: "APP_BLOCKED",
          message: sec.reason,
          details: {
            pid: String(pid),
            appName: sec.appName ?? "",
            bundleId: sec.bundleId ?? "",
          },
        },
        true,
      );
    }

    const args = ["snapshot", `--pid=${pid}`];
    if (windowId !== undefined) args.push(`--window-id=${windowId}`);
    if (windowIndex !== undefined) args.push(`--window-index=${windowIndex}`);
    if (maxDepth !== undefined) args.push(`--max-depth=${maxDepth}`);
    if (maxNodes !== undefined) args.push(`--max-nodes=${maxNodes}`);
    if (includeAll) args.push("--include-all");

    const res = await execHelper(args, 25_000);
    if (!res?.ok) {
      return jsonTextResult(res, true);
    }

    const now = Date.now();
    pruneExpiredSnapshots(now);
    const actualWin = typeof res.windowIndex === "number" ? res.windowIndex : (windowIndex ?? 0);
    const actualWid = typeof res.windowId === "number" ? res.windowId : (windowId ?? null);
    const record = {
      timestampMs: now,
      snapshotId: res.snapshotId ?? null,
      interactiveCount: typeof res.interactiveCount === "number" ? res.interactiveCount : 0,
      windowIndex: actualWin,
      windowId: actualWid,
    };
    lastSnapshotByKey.set(String(pid), record);
    lastSnapshotByKey.set(`${pid}:win:${actualWin}`, record);
    if (actualWid !== null) {
      lastSnapshotByKey.set(`${pid}:wid:${actualWid}`, record);
    }

    return jsonTextResult(res, false);
  },
);

server.registerTool(
  "ax_action",
  {
    description:
      "Execute a background Accessibility action on an element by 1-based index from the latest ax_snapshot(pid) without moving the mouse or stealing window focus. Returns before/after state verification.",
    inputSchema: {
      pid: z.number().int().positive().describe("Target application PID."),
      index: z.number().int().min(1).describe("1-based element index from the latest ax_snapshot(pid)."),
      type: z
        .enum([
          "press",
          "set-value",
          "scroll",
          "scroll-to-visible",
          "increment",
          "decrement",
          "confirm",
          "cancel",
          "show-menu",
          "pick",
          "focus-element",
        ])
        .describe("Accessibility action type to execute."),
      value: z.string().optional().describe("Value string when type is 'set-value'."),
      deltaX: z.number().optional().describe("Horizontal scroll delta when type is 'scroll'."),
      deltaY: z.number().optional().describe("Vertical scroll delta when type is 'scroll'."),
      verifyDelayMs: z
        .number()
        .int()
        .min(0)
        .max(5000)
        .optional()
        .describe("Wait duration in ms before reading post-action state (default from settings or 150ms)."),
      windowId: z.number().int().positive().optional().describe("Optional stable CGWindowID from ax_snapshot."),
      windowIndex: z.number().int().min(0).optional().describe("Optional 0-based window index."),
    },
  },
  async ({ pid, index, type, value, deltaX, deltaY, verifyDelayMs, windowId, windowIndex }) => {
    const sec = checkWarmPidSecurityPolicy(pid);
    if (sec.blocked) {
      return jsonTextResult(
        {
          ok: false,
          command: "action",
          errorCode: "APP_BLOCKED",
          message: sec.reason,
          details: {
            pid: String(pid),
            appName: sec.appName ?? "",
            bundleId: sec.bundleId ?? "",
          },
        },
        true,
      );
    }

    if (REQUIRE_SNAPSHOT) {
      const now = Date.now();
      pruneExpiredSnapshots(now);
      const key =
        windowId !== undefined
          ? `${pid}:wid:${windowId}`
          : windowIndex !== undefined
            ? `${pid}:win:${windowIndex}`
            : String(pid);
      const last = lastSnapshotByKey.get(key);
      const ageMs = last ? now - last.timestampMs : Number.POSITIVE_INFINITY;
      if (!last || ageMs > SNAPSHOT_TTL_MS) {
        const winHint =
          windowId !== undefined
            ? `, windowId=${windowId}`
            : windowIndex !== undefined
              ? `, windowIndex=${windowIndex}`
              : "";
        return jsonTextResult(
          {
            ok: false,
            command: "action",
            errorCode: "SNAPSHOT_REQUIRED",
            message: !last
              ? `No ax_snapshot recorded for pid ${pid}${winHint} in this session. Call ax_snapshot(pid=${pid}${winHint}) first before calling ax_action.`
              : `Last ax_snapshot for pid ${pid}${winHint} is ${Math.round(ageMs / 1000)}s old (>120s). Call ax_snapshot(pid=${pid}${winHint}) again to refresh element indices before ax_action.`,
            pid,
          },
          true,
        );
      }
    }

    const delayMs = verifyDelayMs ?? DEFAULT_VERIFY_DELAY_MS;
    const args = [
      "action",
      `--pid=${pid}`,
      `--index=${index}`,
      `--type=${type}`,
      `--verify-delay-ms=${delayMs}`,
    ];
    if (value !== undefined) args.push(`--value=${value}`);
    if (deltaX !== undefined) args.push(`--delta-x=${deltaX}`);
    if (deltaY !== undefined) args.push(`--delta-y=${deltaY}`);
    if (windowId !== undefined) args.push(`--window-id=${windowId}`);
    if (windowIndex !== undefined) args.push(`--window-index=${windowIndex}`);

    const res = await execHelper(args, Math.max(20_000, delayMs + 15_000));
    return jsonTextResult(res, !res?.ok);
  },
);

server.registerTool(
  "ax_screenshot",
  {
    description:
      "Capture a background window screenshot of a macOS application by PID via ScreenCaptureKit without bringing it to the foreground. Use as visual fallback when ax_snapshot lacks layout/canvas details.",
    inputSchema: {
      pid: z.number().int().positive().describe("Target application PID."),
      maxWidth: z.number().int().min(256).max(3840).optional().describe("Max image width in pixels (default 1280)."),
      quality: z.number().min(0.1).max(1.0).optional().describe("JPEG quality 0.1–1.0 (default 0.72)."),
      format: z.enum(["jpeg", "png"]).optional().describe("Output image format (default 'jpeg')."),
      windowId: z.number().int().positive().optional().describe("Optional stable CGWindowID to capture."),
      windowIndex: z.number().int().min(0).optional().describe("0-based window index (default 0)."),
    },
  },
  async ({ pid, maxWidth, quality, format, windowId, windowIndex }) => {
    const sec = checkWarmPidSecurityPolicy(pid);
    if (sec.blocked) {
      return jsonTextResult(
        {
          ok: false,
          command: "screenshot",
          errorCode: "APP_BLOCKED",
          message: sec.reason,
          details: {
            pid: String(pid),
            appName: sec.appName ?? "",
            bundleId: sec.bundleId ?? "",
          },
        },
        true,
      );
    }

    const resolvedMaxWidth = maxWidth ?? DEFAULT_MAX_WIDTH;
    const resolvedQuality = quality ?? DEFAULT_JPEG_QUALITY;
    const resolvedFormat = format ?? "jpeg";

    const args = [
      "screenshot",
      `--pid=${pid}`,
      `--max-width=${resolvedMaxWidth}`,
      `--quality=${resolvedQuality}`,
      `--format=${resolvedFormat}`,
    ];
    if (windowId !== undefined) args.push(`--window-id=${windowId}`);
    if (windowIndex !== undefined) args.push(`--window-index=${windowIndex}`);

    const res = await execHelper(args, 25_000);
    if (!res?.ok) {
      return jsonTextResult(res, true);
    }
    if (!res.base64) {
      return jsonTextResult(
        {
          ok: false,
          command: "screenshot",
          errorCode: "MISSING_IMAGE_DATA",
          message: "ax-helper succeeded but returned no base64 image payload.",
        },
        true,
      );
    }

    const now = Date.now();
    pruneExpiredSnapshots(now);
    const actualWid = typeof res.windowId === "number" ? res.windowId : (windowId ?? null);
    const actualWinIdx = typeof res.windowIndex === "number" ? res.windowIndex : (windowIndex ?? null);
    const shotRec = {
      timestampMs: now,
      windowId: actualWid,
      windowIndex: actualWinIdx,
      width: typeof res.width === "number" ? res.width : 0,
      height: typeof res.height === "number" ? res.height : 0,
    };
    lastScreenshotByKey.set(String(pid), shotRec);
    if (actualWid !== null) {
      lastScreenshotByKey.set(`${pid}:wid:${actualWid}`, shotRec);
    }
    if (actualWinIdx !== null) {
      lastScreenshotByKey.set(`${pid}:win:${actualWinIdx}`, shotRec);
    }

    const { base64, ...metadata } = res;
    const mimeType = res.mimeType || (resolvedFormat === "png" ? "image/png" : "image/jpeg");

    return {
      content: [
        { type: "text", text: JSON.stringify(metadata, null, 2) },
        { type: "image", data: base64, mimeType },
      ],
    };
  },
);

server.registerTool(
  "ax_virtual_input",
  {
    description:
      "Visual fallback for custom-drawn/sparse UIs (Qt, Canvas, charts): deliver process-targeted background mouse clicks, drags, scrolls, shortcuts, or text typing via CGEvent.postToPid without moving the physical mouse cursor. Requires a recent ax_screenshot(pid) before coordinate actions.",
    inputSchema: {
      pid: z.number().int().positive().describe("Target application PID."),
      type: z
        .enum([
          "click",
          "double_click",
          "right_click",
          "hover",
          "drag",
          "scroll",
          "press_key",
          "type_text",
        ])
        .describe("Virtual pointer or keyboard action type."),
      windowId: z
        .number()
        .int()
        .positive()
        .optional()
        .describe("Recommended stable CGWindowID from ax_screenshot or ax_snapshot."),
      windowIndex: z.number().int().min(0).optional().describe("Optional 0-based window index."),
      x: z.number().optional().describe("Target X coordinate (in screenshot pixels or window points per coordinateSpace)."),
      y: z.number().optional().describe("Target Y coordinate (in screenshot pixels or window points per coordinateSpace)."),
      toX: z.number().optional().describe("Destination X coordinate when type is 'drag'."),
      toY: z.number().optional().describe("Destination Y coordinate when type is 'drag'."),
      coordinateSpace: z
        .enum(["screenshot", "window"])
        .optional()
        .describe("Coordinate system for x/y/toX/toY: 'screenshot' auto-scales from last ax_screenshot pixels, 'window' uses window-local points."),
      key: z
        .string()
        .optional()
        .describe("Key or shortcut when type is 'press_key' (e.g. 'enter', 'escape', 'cmd+a', 'cmd+shift+s')."),
      modifiers: z
        .array(z.enum(["cmd", "ctrl", "alt", "shift", "fn"]))
        .optional()
        .describe("Optional modifier keys for 'press_key'."),
      text: z.string().optional().describe("Text string to type directly without touching clipboard when type is 'type_text'."),
      deltaX: z.number().optional().describe("Horizontal wheel delta when type is 'scroll'."),
      deltaY: z.number().optional().describe("Vertical wheel delta when type is 'scroll'."),
      steps: z.number().int().min(2).max(40).optional().describe("Interpolation steps when type is 'drag' (default 10)."),
      showCursor: z
        .boolean()
        .optional()
        .describe("Override click-through virtual cursor overlay (defaults to PASEO_AX_SHOW_VIRTUAL_CURSOR)."),
      verifyImage: z
        .boolean()
        .optional()
        .describe("Capture lightweight before/after thumbnails to report imageChanged boolean."),
      verifyDelayMs: z
        .number()
        .int()
        .min(0)
        .max(5000)
        .optional()
        .describe("Post-action wait duration in ms (default from env or 150ms)."),
    },
  },
  async ({
    pid,
    type,
    windowId,
    windowIndex,
    x,
    y,
    toX,
    toY,
    coordinateSpace,
    key,
    modifiers,
    text,
    deltaX,
    deltaY,
    steps,
    showCursor,
    verifyImage,
    verifyDelayMs,
  }) => {
    const sec = checkWarmPidSecurityPolicy(pid);
    if (sec.blocked) {
      return jsonTextResult(
        {
          ok: false,
          command: "virtual-input",
          errorCode: "APP_BLOCKED",
          message: sec.reason,
          details: {
            pid: String(pid),
            appName: sec.appName ?? "",
            bundleId: sec.bundleId ?? "",
          },
        },
        true,
      );
    }

    const isPointerAction = VIRTUAL_POINTER_TYPES.has(type);
    const now = Date.now();
    pruneExpiredSnapshots(now);
    const shotKey =
      windowId !== undefined
        ? `${pid}:wid:${windowId}`
        : windowIndex !== undefined
          ? `${pid}:win:${windowIndex}`
          : String(pid);
    const lastShot = lastScreenshotByKey.get(shotKey);

    if (isPointerAction && REQUIRE_SCREENSHOT) {
      const ageMs = lastShot ? now - lastShot.timestampMs : Number.POSITIVE_INFINITY;
      if (!lastShot || ageMs > SNAPSHOT_TTL_MS) {
        const winHint =
          windowId !== undefined
            ? `, windowId=${windowId}`
            : windowIndex !== undefined
              ? `, windowIndex=${windowIndex}`
              : "";
        return jsonTextResult(
          {
            ok: false,
            command: "virtual-input",
            errorCode: "SCREENSHOT_REQUIRED",
            message: !lastShot
              ? `No ax_screenshot recorded for pid ${pid}${winHint} in this session. Call ax_screenshot(pid=${pid}${winHint}) first before coordinate-based ax_virtual_input.`
              : `Last ax_screenshot for pid ${pid}${winHint} is ${Math.round(ageMs / 1000)}s old (>120s). Call ax_screenshot(pid=${pid}${winHint}) again before ax_virtual_input.`,
            pid,
          },
          true,
        );
      }
    }

    const delayMs = verifyDelayMs ?? DEFAULT_VERIFY_DELAY_MS;
    const resolvedCoordSpace = coordinateSpace ?? (isPointerAction && lastShot ? "screenshot" : "window");
    const resolvedWindowId = windowId ?? (windowIndex === undefined ? (lastShot?.windowId ?? undefined) : undefined);
    const shouldShowCursor = showCursor ?? DEFAULT_SHOW_VIRTUAL_CURSOR;

    const args = [
      "virtual-input",
      `--pid=${pid}`,
      `--type=${type}`,
      `--verify-delay-ms=${delayMs}`,
    ];
    if (resolvedWindowId !== undefined) args.push(`--window-id=${resolvedWindowId}`);
    if (windowIndex !== undefined) args.push(`--window-index=${windowIndex}`);
    if (isPointerAction) {
      args.push(`--coordinate-space=${resolvedCoordSpace}`);
      if (resolvedCoordSpace === "screenshot" && lastShot && lastShot.width > 0 && lastShot.height > 0) {
        args.push(`--screenshot-width=${lastShot.width}`);
        args.push(`--screenshot-height=${lastShot.height}`);
      }
    }
    if (x !== undefined) args.push(`--x=${x}`);
    if (y !== undefined) args.push(`--y=${y}`);
    if (toX !== undefined) args.push(`--to-x=${toX}`);
    if (toY !== undefined) args.push(`--to-y=${toY}`);
    if (key !== undefined) args.push(`--key=${key}`);
    if (modifiers && modifiers.length > 0) args.push(`--modifiers=${modifiers.join(",")}`);
    if (text !== undefined) args.push(`--text=${text}`);
    if (deltaX !== undefined) args.push(`--delta-x=${deltaX}`);
    if (deltaY !== undefined) args.push(`--delta-y=${deltaY}`);
    if (steps !== undefined) args.push(`--steps=${steps}`);
    if (shouldShowCursor) args.push("--show-cursor");
    if (verifyImage) args.push("--verify-image");

    const res = await execHelper(args, Math.max(25_000, delayMs + 20_000));
    return jsonTextResult(res, !res?.ok);
  },
);

function cleanupChildren() {
  for (const child of activeChildren) {
    try {
      child.kill("SIGTERM");
    } catch {
      // ignore
    }
  }
  activeChildren.clear();
}

process.on("SIGTERM", () => {
  cleanupChildren();
  process.exit(0);
});
process.on("SIGINT", () => {
  cleanupChildren();
  process.exit(0);
});
process.stdin.on("end", () => {
  cleanupChildren();
});

async function main() {
  const transport = new StdioServerTransport();
  await server.connect(transport);
}

main().catch((error) => {
  console.error("[paseo-ax-computer-use] Fatal MCP server error:", error);
  process.exit(1);
});
