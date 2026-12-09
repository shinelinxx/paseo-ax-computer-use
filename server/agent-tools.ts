import { execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  defineAgentTool,
  type AgentToolDefinition,
  type AgentToolResult,
} from "@getpaseo/plugin/server";
import { z } from "zod";
import { parseCsvList, type AxSettings } from "../shared/settings";
import { resolveAxHelperBinary, resolvePluginRoot } from "./paths";
import { getBlockedReason, normalizeCsvEnv, type ExtraBlockPolicy } from "./security";

const SNAPSHOT_TTL_MS = 120_000;
const APP_CACHE_TTL_MS = 10_000;
const SCREENSHOT_TMP_DIR = path.join(os.tmpdir(), "paseo-ax-computer-use");
const MAX_CACHED_SCREENSHOTS = 30;

interface CachedAppEntry {
  pid: number;
  name: string;
  bundleId: string;
  blocked: boolean;
  blockedReason: string | null;
}

interface HelperJsonResult {
  ok?: boolean;
  errorCode?: string;
  message?: string;
  apps?: Array<{
    pid?: number;
    name?: string;
    bundleId?: string;
    blocked?: boolean;
    blockedReason?: string | null;
    [key: string]: unknown;
  }>;
  snapshotId?: string | null;
  interactiveCount?: number;
  windowIndex?: number;
  [key: string]: unknown;
}

const lastSnapshotBySessionPid = new Map<
  string,
  {
    timestampMs: number;
    snapshotId: string | null;
    interactiveCount: number;
    windowIndex: number;
  }
>();

const appCache: {
  updatedAt: number;
  byPid: Map<number, CachedAppEntry>;
} = {
  updatedAt: 0,
  byPid: new Map(),
};

function toolResult(payload: Record<string, unknown>, isError = false): AgentToolResult {
  return {
    text: JSON.stringify(payload, null, 2),
    structuredContent: payload,
    ...(isError ? { isError: true } : {}),
  };
}

function buildExtraPolicy(values: AxSettings): ExtraBlockPolicy {
  return {
    bundleIds: parseCsvList(values.extraBlockedBundleIds),
    nameKeywords: parseCsvList(values.extraBlockedNames),
  };
}

function buildHelperEnv(values: AxSettings): NodeJS.ProcessEnv {
  return {
    ...process.env,
    PASEO_AX_EXTRA_BLOCKED_BUNDLES: normalizeCsvEnv(values.extraBlockedBundleIds),
    PASEO_AX_EXTRA_BLOCKED_NAMES: normalizeCsvEnv(values.extraBlockedNames),
  };
}

function execHelper(
  args: string[],
  values: AxSettings,
  timeoutMs = 20_000,
  signal?: AbortSignal,
): Promise<HelperJsonResult> {
  return new Promise((resolve) => {
    const pluginRoot = resolvePluginRoot();
    const binary = resolveAxHelperBinary(pluginRoot);
    if (!binary.exists || !binary.executable) {
      resolve({
        ok: false,
        errorCode: "BINARY_NOT_FOUND",
        message:
          "ax-helper binary not found or not executable. Run ./scripts/build-swift.sh (or click Rebuild Binary in Paseo Settings).",
      });
      return;
    }

    execFile(
      binary.path,
      args,
      {
        cwd: pluginRoot,
        env: buildHelperEnv(values),
        timeout: timeoutMs,
        maxBuffer: 32 * 1024 * 1024,
        signal,
      },
      (error, stdout, stderr) => {
        const rawOut = (stdout ?? "").trim();
        if (rawOut) {
          try {
            const parsed = JSON.parse(rawOut) as HelperJsonResult;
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

function applySecurityTagsToApps(
  apps: NonNullable<HelperJsonResult["apps"]>,
  extraPolicy: ExtraBlockPolicy,
) {
  return apps.map((app) => {
    const jsReason = getBlockedReason({ name: app.name, bundleId: app.bundleId }, extraPolicy);
    const blocked = Boolean(app.blocked || jsReason);
    const blockedReason = app.blockedReason ?? jsReason ?? null;
    return {
      ...app,
      blocked,
      blockedReason,
    };
  });
}

function updateAppCacheFromList(apps: ReturnType<typeof applySecurityTagsToApps>) {
  appCache.byPid.clear();
  for (const app of apps) {
    if (typeof app.pid !== "number") continue;
    appCache.byPid.set(app.pid, {
      pid: app.pid,
      name: typeof app.name === "string" ? app.name : "",
      bundleId: typeof app.bundleId === "string" ? app.bundleId : "",
      blocked: Boolean(app.blocked),
      blockedReason: app.blockedReason ?? null,
    });
  }
  appCache.updatedAt = Date.now();
}

async function checkPidSecurityPolicy(
  pid: number,
  values: AxSettings,
  signal?: AbortSignal,
): Promise<{
  blocked: boolean;
  reason: string | null;
  appName: string | null;
  bundleId: string | null;
}> {
  const extraPolicy = buildExtraPolicy(values);
  const now = Date.now();
  const cached = appCache.byPid.get(pid);
  if (cached && now - appCache.updatedAt <= APP_CACHE_TTL_MS) {
    const reason =
      cached.blockedReason
      ?? getBlockedReason({ name: cached.name, bundleId: cached.bundleId }, extraPolicy);
    return reason
      ? { blocked: true, reason, appName: cached.name, bundleId: cached.bundleId }
      : { blocked: false, reason: null, appName: cached.name, bundleId: cached.bundleId };
  }

  const listRes = await execHelper(["list-apps", "--include-accessory"], values, 10_000, signal);
  if (listRes?.ok && Array.isArray(listRes.apps)) {
    const tagged = applySecurityTagsToApps(listRes.apps, extraPolicy);
    updateAppCacheFromList(tagged);
    const found = appCache.byPid.get(pid);
    if (found) {
      const reason =
        found.blockedReason
        ?? getBlockedReason({ name: found.name, bundleId: found.bundleId }, extraPolicy);
      return reason
        ? { blocked: true, reason, appName: found.name, bundleId: found.bundleId }
        : { blocked: false, reason: null, appName: found.name, bundleId: found.bundleId };
    }
  }

  return { blocked: false, reason: null, appName: null, bundleId: null };
}

function pruneOldScreenshots() {
  try {
    if (!fs.existsSync(SCREENSHOT_TMP_DIR)) return;
    const entries = fs
      .readdirSync(SCREENSHOT_TMP_DIR)
      .map((name) => {
        const fullPath = path.join(SCREENSHOT_TMP_DIR, name);
        try {
          const stat = fs.statSync(fullPath);
          return stat.isFile() ? { fullPath, mtimeMs: stat.mtimeMs } : null;
        } catch {
          return null;
        }
      })
      .filter((entry): entry is { fullPath: string; mtimeMs: number } => entry !== null)
      .sort((a, b) => b.mtimeMs - a.mtimeMs);

    for (const stale of entries.slice(MAX_CACHED_SCREENSHOTS)) {
      try {
        fs.unlinkSync(stale.fullPath);
      } catch {
        // Ignore cleanup failures.
      }
    }
  } catch {
    // Ignore cleanup failures.
  }
}

export function createAxAgentTools(values: AxSettings): AgentToolDefinition[] {
  const extraPolicy = buildExtraPolicy(values);

  const axListAppsTool = defineAgentTool({
    name: "ax_list_apps",
    title: "AX List Apps",
    description:
      "List running macOS applications with PID, bundle ID, window count, and security blocklist status. Call this first to discover target PIDs.",
    input: z.object({
      includeAccessory: z
        .boolean()
        .optional()
        .describe("Include accessory/menu-bar apps in addition to regular desktop apps."),
    }),
    async execute({ includeAccessory }, { signal }) {
      const args = ["list-apps"];
      if (includeAccessory) {
        args.push("--include-accessory");
      }
      const res = await execHelper(args, values, 15_000, signal);
      if (!res?.ok) {
        return toolResult(res, true);
      }

      const taggedApps = Array.isArray(res.apps)
        ? applySecurityTagsToApps(res.apps, extraPolicy)
        : [];
      updateAppCacheFromList(taggedApps);

      return toolResult(
        {
          ...res,
          count: taggedApps.length,
          apps: taggedApps,
        },
        false,
      );
    },
  });

  const axSnapshotTool = defineAgentTool({
    name: "ax_snapshot",
    title: "AX Snapshot",
    description:
      "Capture a semantic Accessibility UI tree snapshot of a background macOS application window by PID without stealing mouse or focus. Returns 1-based interactive element indices for ax_action.",
    input: z.object({
      pid: z.number().int().positive().describe("Target application PID from ax_list_apps."),
      windowIndex: z.number().int().min(0).optional().describe("0-based window index (default 0)."),
      maxDepth: z.number().int().min(1).max(30).optional().describe("Max AX tree depth (default 12)."),
      maxNodes: z.number().int().min(1).max(1500).optional().describe("Max returned nodes (default 250)."),
      includeAll: z
        .boolean()
        .optional()
        .describe("Include non-interactive structural nodes in addition to interactive controls."),
    }),
    async execute({ pid, windowIndex, maxDepth, maxNodes, includeAll }, { agent, signal }) {
      const sec = await checkPidSecurityPolicy(pid, values, signal);
      if (sec.blocked) {
        return toolResult(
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

      const res = await execHelper(args, values, 25_000, signal);
      if (!res?.ok) {
        return toolResult(res, true);
      }

      const key = `${agent.id}:${pid}`;
      lastSnapshotBySessionPid.set(key, {
        timestampMs: Date.now(),
        snapshotId: typeof res.snapshotId === "string" ? res.snapshotId : null,
        interactiveCount: typeof res.interactiveCount === "number" ? res.interactiveCount : 0,
        windowIndex: typeof res.windowIndex === "number" ? res.windowIndex : (windowIndex ?? 0),
      });

      return toolResult(res, false);
    },
  });

  const axActionTool = defineAgentTool({
    name: "ax_action",
    title: "AX Action",
    description:
      "Execute a background Accessibility action on an element by 1-based index from the latest ax_snapshot(pid) without moving the mouse or stealing window focus. Returns before/after state verification.",
    input: z.object({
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
    }),
    async execute(
      { pid, index, type, value, deltaX, deltaY, verifyDelayMs, windowIndex },
      { agent, signal },
    ) {
      const sec = await checkPidSecurityPolicy(pid, values, signal);
      if (sec.blocked) {
        return toolResult(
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

      if (values.requireSnapshotBeforeAction) {
        const key = `${agent.id}:${pid}`;
        const last = lastSnapshotBySessionPid.get(key);
        const ageMs = last ? Date.now() - last.timestampMs : Number.POSITIVE_INFINITY;
        if (!last || ageMs > SNAPSHOT_TTL_MS) {
          return toolResult(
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

      const delayMs = verifyDelayMs ?? values.defaultVerifyDelayMs;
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

      const res = await execHelper(args, values, Math.max(20_000, delayMs + 15_000), signal);
      return toolResult(res, !res?.ok);
    },
  });

  const axScreenshotTool = defineAgentTool({
    name: "ax_screenshot",
    title: "AX Screenshot",
    description:
      "Capture a background window screenshot of a macOS application by PID via ScreenCaptureKit without bringing it to the foreground. Saves the compressed image locally and returns outputPath + metadata for visual fallback inspection.",
    input: z.object({
      pid: z.number().int().positive().describe("Target application PID."),
      maxWidth: z.number().int().min(256).max(3840).optional().describe("Max image width in pixels (default 1280)."),
      quality: z.number().min(0.1).max(1.0).optional().describe("JPEG quality 0.1–1.0 (default 0.72)."),
      format: z.enum(["jpeg", "png"]).optional().describe("Output image format (default 'jpeg')."),
      windowIndex: z.number().int().min(0).optional().describe("0-based window index (default 0)."),
      outputPath: z
        .string()
        .optional()
        .describe("Optional output file path; defaults to /tmp/paseo-ax-computer-use/shot-<pid>-<ts>.<ext>."),
    }),
    async execute({ pid, maxWidth, quality, format, windowIndex, outputPath }, { signal }) {
      const sec = await checkPidSecurityPolicy(pid, values, signal);
      if (sec.blocked) {
        return toolResult(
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

      const resolvedMaxWidth = maxWidth ?? values.defaultMaxWidth;
      const resolvedQuality = quality ?? values.defaultJpegQuality;
      const resolvedFormat = format ?? "jpeg";
      const ext = resolvedFormat === "png" ? "png" : "jpg";
      const targetPath =
        outputPath && outputPath.trim().length > 0
          ? path.resolve(outputPath.trim())
          : path.join(SCREENSHOT_TMP_DIR, `shot-${pid}-${Date.now()}.${ext}`);

      try {
        fs.mkdirSync(path.dirname(targetPath), { recursive: true });
      } catch {
        // Let ax-helper surface any path write failure.
      }

      const args = [
        "screenshot",
        `--pid=${pid}`,
        `--max-width=${resolvedMaxWidth}`,
        `--quality=${resolvedQuality}`,
        `--format=${resolvedFormat}`,
        `--output=${targetPath}`,
        "--no-base64",
      ];
      if (windowIndex !== undefined) args.push(`--window-index=${windowIndex}`);

      const res = await execHelper(args, values, 25_000, signal);
      if (!res?.ok) {
        return toolResult(res, true);
      }

      if (!outputPath) {
        pruneOldScreenshots();
      }

      return toolResult(
        {
          ...res,
          outputPath: targetPath,
          hint: "Screenshot saved locally. Inspect the image with read_file(outputPath) or show it to the user via Inline UI Image(outputPath).",
        },
        false,
      );
    },
  });

  return [axListAppsTool, axSnapshotTool, axActionTool, axScreenshotTool];
}
