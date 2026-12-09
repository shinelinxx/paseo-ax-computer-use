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
  "com.tabby.tabby",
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
  // System Auth / Security Agents
  "com.apple.securityagent",
  "com.apple.localauthentication.uiagent",
  "com.apple.coreauthui",
]);

const DEFAULT_BLOCKED_NAME_KEYWORDS = [
  "1password",
  "bitwarden",
  "keepass",
  "keychain access",
  "钥匙串访问",
  "passwords",
  "密码",
  "lastpass",
  "dashlane",
  "nordpass",
  "enpass",
  "terminal",
  "终端",
  "iterm",
  "ghostty",
  "alacritty",
  "kitty",
  "wezterm",
  "warp",
  "securityagent",
];

function parseEnvList(raw) {
  if (!raw) return [];
  return raw
    .split(/[,\n]+/)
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
const REQUIRE_SNAPSHOT = (process.env.PASEO_AX_REQUIRE_SNAPSHOT ?? "true").trim().toLowerCase() !== "false";
const DEFAULT_MAX_WIDTH = parseIntEnv("PASEO_AX_MAX_WIDTH", 1280, 320, 2560);
const DEFAULT_JPEG_QUALITY = parseFloatEnv("PASEO_AX_JPEG_QUALITY", 0.72, 0.2, 1.0);
const DEFAULT_VERIFY_DELAY_MS = parseIntEnv("PASEO_AX_VERIFY_DELAY_MS", 150, 0, 3000);

/** @type {Map<number, { timestampMs: number, snapshotId: string | null, interactiveCount: number, windowIndex: number }>} */
const lastSnapshotByPid = new Map();

/** @type {{ updatedAt: number, byPid: Map<number, { pid: number, name: string, bundleId: string, blocked: boolean, blockedReason: string | null }> }} */
const appCache = {
  updatedAt: 0,
  byPid: new Map(),
};

function isExecutableFile(filePath) {
  try {
    fs.accessSync(filePath, fs.constants.X_OK);
    return fs.statSync(filePath).isFile();
  } catch {
    return false;
  }
}

function resolveAxHelperBinary() {
  const candidates = [];
  const envBin = process.env.PASEO_AX_HELPER_BIN?.trim();
  if (envBin) {
    candidates.push(path.resolve(envBin));
  }
  candidates.push(path.join(PLUGIN_DIR, "bin", "ax-helper"));
  candidates.push(path.join(os.homedir(), ".cache", "paseo-ax-computer-use", "ax-helper"));

  for (const candidate of candidates) {
    if (isExecutableFile(candidate)) {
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
  for (const kw of DEFAULT_BLOCKED_NAME_KEYWORDS) {
    if (lowerName === kw || lowerName.includes(kw)) {
      return `Sensitive app blocked by default security policy (matched keyword: ${kw})`;
    }
  }
  for (const kw of EXTRA_BLOCKED_NAMES) {
    if (lowerName === kw || lowerName.includes(kw)) {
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

function execHelper(args, timeoutMs = 20_000) {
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

    execFile(
      binPath,
      args,
      {
        cwd: PLUGIN_DIR,
        env: process.env,
        timeout: timeoutMs,
        maxBuffer: 32 * 1024 * 1024,
      },
      (error, stdout, stderr) => {
        const rawOut = (stdout ?? "").trim();
        if (rawOut) {
          try {
            const parsed = JSON.parse(rawOut);
            resolve(parsed);
            return;
          } catch {
            // Fall through to structured error payload.
          }
        }
        resolve({
          ok: false,
          errorCode: error ? "HELPER_EXEC_FAILED" : "INVALID_HELPER_OUTPUT",
          message:
            (stderr ?? "").trim()
            || error?.message
            || "ax-helper produced empty or non-JSON output.",
        });
      },
    );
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
      blocked: Boolean(app.blocked),
      blockedReason: app.blockedReason ?? null,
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

async function checkPidSecurityPolicy(pid) {
  const now = Date.now();
  const cached = appCache.byPid.get(pid);
  if (cached && now - appCache.updatedAt <= APP_CACHE_TTL_MS) {
    const reason = cached.blockedReason ?? getJsBlockedReason(cached.name, cached.bundleId);
    return reason
      ? { blocked: true, reason, appName: cached.name, bundleId: cached.bundleId }
      : { blocked: false, reason: null, appName: cached.name, bundleId: cached.bundleId };
  }

  const listRes = await execHelper(["list-apps", "--include-accessory"], 10_000);
  if (listRes?.ok && Array.isArray(listRes.apps)) {
    const tagged = applySecurityTagsToApps(listRes.apps);
    updateAppCacheFromList(tagged);
    const found = appCache.byPid.get(pid);
    if (found) {
      const reason = found.blockedReason ?? getJsBlockedReason(found.name, found.bundleId);
      return reason
        ? { blocked: true, reason, appName: found.name, bundleId: found.bundleId }
        : { blocked: false, reason: null, appName: found.name, bundleId: found.bundleId };
    }
  }

  return { blocked: false, reason: null, appName: null, bundleId: null };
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
      windowIndex: z.number().int().min(0).optional().describe("0-based window index (default 0)."),
      maxDepth: z.number().int().min(1).max(30).optional().describe("Max AX tree depth (default 12)."),
      maxNodes: z.number().int().min(1).max(1500).optional().describe("Max returned nodes (default 250)."),
      includeAll: z
        .boolean()
        .optional()
        .describe("Include non-interactive structural nodes in addition to interactive controls."),
    },
  },
  async ({ pid, windowIndex, maxDepth, maxNodes, includeAll }) => {
    const sec = await checkPidSecurityPolicy(pid);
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
    if (windowIndex !== undefined) args.push(`--window-index=${windowIndex}`);
    if (maxDepth !== undefined) args.push(`--max-depth=${maxDepth}`);
    if (maxNodes !== undefined) args.push(`--max-nodes=${maxNodes}`);
    if (includeAll) args.push("--include-all");

    const res = await execHelper(args, 25_000);
    if (!res?.ok) {
      return jsonTextResult(res, true);
    }

    lastSnapshotByPid.set(pid, {
      timestampMs: Date.now(),
      snapshotId: res.snapshotId ?? null,
      interactiveCount: typeof res.interactiveCount === "number" ? res.interactiveCount : 0,
      windowIndex: typeof res.windowIndex === "number" ? res.windowIndex : (windowIndex ?? 0),
    });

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
      windowIndex: z.number().int().min(0).optional().describe("Optional 0-based window index."),
    },
  },
  async ({ pid, index, type, value, deltaX, deltaY, verifyDelayMs, windowIndex }) => {
    const sec = await checkPidSecurityPolicy(pid);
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
      const last = lastSnapshotByPid.get(pid);
      const ageMs = last ? Date.now() - last.timestampMs : Number.POSITIVE_INFINITY;
      if (!last || ageMs > SNAPSHOT_TTL_MS) {
        return jsonTextResult(
          {
            ok: false,
            command: "action",
            errorCode: "SNAPSHOT_REQUIRED",
            message: !last
              ? `No ax_snapshot recorded for pid ${pid} in this session. Call ax_snapshot(pid=${pid}) first before calling ax_action.`
              : `Last ax_snapshot for pid ${pid} is ${Math.round(ageMs / 1000)}s old (>120s). Call ax_snapshot(pid=${pid}) again to refresh element indices before ax_action.`,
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
      windowIndex: z.number().int().min(0).optional().describe("0-based window index (default 0)."),
    },
  },
  async ({ pid, maxWidth, quality, format, windowIndex }) => {
    const sec = await checkPidSecurityPolicy(pid);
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
    if (windowIndex !== undefined) args.push(`--window-index=${windowIndex}`);

    const res = await execHelper(args, 25_000);
    if (!res?.ok || !res.base64) {
      return jsonTextResult(res, true);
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

async function main() {
  const transport = new StdioServerTransport();
  await server.connect(transport);
}

main().catch((error) => {
  console.error("[paseo-ax-computer-use] Fatal MCP server error:", error);
  process.exit(1);
});
