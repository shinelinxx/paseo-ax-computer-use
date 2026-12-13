import { execFile } from "node:child_process";
import crypto from "node:crypto";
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
import {
  getCachedAxHelperBinary,
  getCachedPluginRoot,
  invalidateBinaryCache,
} from "./paths";
import {
  getBlockedReason,
  mergeExtraBlockedEnv,
  type ExtraBlockPolicy,
} from "./security";

const SNAPSHOT_TTL_MS = 120_000;
const APP_CACHE_TTL_MS = 10_000;
const MAX_SNAPSHOT_ENTRIES = 500;
const MAX_CACHED_SCREENSHOTS = 30;

interface CachedAppEntry {
  pid: number;
  name: string;
  bundleId: string;
}

interface SnapshotRecord {
  timestampMs: number;
  snapshotId: string | null;
  interactiveCount: number;
  windowIndex: number;
  windowId: number | null;
}

interface ScreenshotRecord {
  timestampMs: number;
  windowId: number | null;
  windowIndex: number | null;
  width: number;
  height: number;
}

const VIRTUAL_POINTER_TYPES = new Set([
  "click",
  "double_click",
  "right_click",
  "hover",
  "drag",
  "scroll",
]);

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
  windowId?: number;
  width?: number;
  height?: number;
  [key: string]: unknown;
}

const lastSnapshotBySessionPid = new Map<string, SnapshotRecord>();
const lastScreenshotBySessionPid = new Map<string, ScreenshotRecord>();

const appCache: {
  updatedAt: number;
  byPid: Map<number, CachedAppEntry>;
} = {
  updatedAt: 0,
  byPid: new Map(),
};

export function clearAgentSnapshots(agentId: string): void {
  const prefix = `${agentId}:`;
  for (const key of lastSnapshotBySessionPid.keys()) {
    if (key.startsWith(prefix)) {
      lastSnapshotBySessionPid.delete(key);
    }
  }
  for (const key of lastScreenshotBySessionPid.keys()) {
    if (key.startsWith(prefix)) {
      lastScreenshotBySessionPid.delete(key);
    }
  }
}

export function clearAllSnapshots(): void {
  lastSnapshotBySessionPid.clear();
  lastScreenshotBySessionPid.clear();
  appCache.byPid.clear();
  appCache.updatedAt = 0;
}

function pruneExpiredSnapshots(now = Date.now()): void {
  for (const [key, entry] of lastSnapshotBySessionPid.entries()) {
    if (now - entry.timestampMs > SNAPSHOT_TTL_MS) {
      lastSnapshotBySessionPid.delete(key);
    }
  }
  for (const [key, entry] of lastScreenshotBySessionPid.entries()) {
    if (now - entry.timestampMs > SNAPSHOT_TTL_MS) {
      lastScreenshotBySessionPid.delete(key);
    }
  }
  if (lastSnapshotBySessionPid.size > MAX_SNAPSHOT_ENTRIES) {
    const excess = lastSnapshotBySessionPid.size - MAX_SNAPSHOT_ENTRIES;
    let removed = 0;
    for (const key of lastSnapshotBySessionPid.keys()) {
      lastSnapshotBySessionPid.delete(key);
      removed += 1;
      if (removed >= excess) break;
    }
  }
  if (lastScreenshotBySessionPid.size > MAX_SNAPSHOT_ENTRIES) {
    const excess = lastScreenshotBySessionPid.size - MAX_SNAPSHOT_ENTRIES;
    let removed = 0;
    for (const key of lastScreenshotBySessionPid.keys()) {
      lastScreenshotBySessionPid.delete(key);
      removed += 1;
      if (removed >= excess) break;
    }
  }
}

function toolResult(payload: Record<string, unknown>, isError = false): AgentToolResult {
  return {
    text: JSON.stringify(payload, null, 2),
    structuredContent: payload,
    ...(isError ? { isError: true } : {}),
  };
}

function buildExtraPolicy(values: AxSettings): ExtraBlockPolicy {
  const mergedBundles = mergeExtraBlockedEnv(
    process.env.PASEO_AX_EXTRA_BLOCKED_BUNDLES,
    values.extraBlockedBundleIds,
  );
  const mergedNames = mergeExtraBlockedEnv(
    process.env.PASEO_AX_EXTRA_BLOCKED_NAMES,
    values.extraBlockedNames,
  );
  return {
    bundleIds: parseCsvList(mergedBundles),
    nameKeywords: parseCsvList(mergedNames),
  };
}

function buildHelperEnv(values: AxSettings): NodeJS.ProcessEnv {
  return {
    ...process.env,
    PASEO_AX_EXTRA_BLOCKED_BUNDLES: mergeExtraBlockedEnv(
      process.env.PASEO_AX_EXTRA_BLOCKED_BUNDLES,
      values.extraBlockedBundleIds,
    ),
    PASEO_AX_EXTRA_BLOCKED_NAMES: mergeExtraBlockedEnv(
      process.env.PASEO_AX_EXTRA_BLOCKED_NAMES,
      values.extraBlockedNames,
    ),
  };
}

function parseJsonWithFallback(raw: string): HelperJsonResult | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  try {
    return JSON.parse(trimmed) as HelperJsonResult;
  } catch {
    const lines = trimmed.split(/\r?\n/).filter(Boolean);
    for (let i = lines.length - 1; i >= 0; i -= 1) {
      try {
        return JSON.parse(lines[i]) as HelperJsonResult;
      } catch {
        // continue
      }
    }
    return null;
  }
}

function hasNullByte(args: readonly string[]): boolean {
  return args.some((arg) => arg.includes("\0"));
}

function execHelper(
  args: string[],
  values: AxSettings,
  timeoutMs = 20_000,
  signal?: AbortSignal,
): Promise<HelperJsonResult> {
  if (signal?.aborted) {
    return Promise.resolve({
      ok: false,
      errorCode: "ABORTED",
      message: "Operation aborted before starting ax-helper.",
    });
  }

  if (hasNullByte(args)) {
    return Promise.resolve({
      ok: false,
      errorCode: "INVALID_ARGUMENTS",
      message: "Arguments must not contain NUL bytes (\\0).",
    });
  }

  return new Promise((resolve) => {
    const pluginRoot = getCachedPluginRoot();
    const binary = getCachedAxHelperBinary();
    if (!binary.exists || !binary.executable) {
      resolve({
        ok: false,
        errorCode: "BINARY_NOT_FOUND",
        message:
          "ax-helper binary not found or not executable. Run ./scripts/build-swift.sh (or click Rebuild Binary in Paseo Settings).",
      });
      return;
    }

    try {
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
          const errCode = (error as NodeJS.ErrnoException | null)?.code;
          const errSignal = (error as { signal?: string | null } | null)?.signal ?? null;
          const wasKilled = Boolean((error as { killed?: boolean } | null)?.killed);
          if (errCode === "ENOENT" || errCode === "EACCES") {
            invalidateBinaryCache();
          }

          const parsed = parseJsonWithFallback(stdout ?? "");
          if (parsed && (!errSignal || parsed.ok === false)) {
            resolve(parsed);
            return;
          }

          let errorCode = error ? "HELPER_EXEC_FAILED" : "INVALID_HELPER_OUTPUT";
          if (error) {
            if (error.name === "AbortError" || errCode === "ABORT_ERR") {
              errorCode = "ABORTED";
            } else if (errCode === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER") {
              errorCode = "OUTPUT_TOO_LARGE";
            } else if (wasKilled) {
              errorCode = "HELPER_TIMEOUT";
            } else if (errSignal) {
              errorCode = "HELPER_CRASHED";
            }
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
    } catch (err) {
      resolve({
        ok: false,
        errorCode: "INVALID_ARGUMENTS",
        message: err instanceof Error ? err.message : String(err),
      });
    }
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

function updateAppCacheFromList(apps: NonNullable<HelperJsonResult["apps"]>) {
  appCache.byPid.clear();
  for (const app of apps) {
    if (typeof app.pid !== "number") continue;
    appCache.byPid.set(app.pid, {
      pid: app.pid,
      name: typeof app.name === "string" ? app.name : "",
      bundleId: typeof app.bundleId === "string" ? app.bundleId : "",
    });
  }
  appCache.updatedAt = Date.now();
}

/**
 * Fast-path in-memory security check using warm appCache only (zero extra process spawns).
 * Native ax-helper enforces the exact same policy authoritatively in O(1) via requireTargetApp().
 */
function checkWarmPidSecurityPolicy(
  pid: number,
  values: AxSettings,
): {
  blocked: boolean;
  reason: string | null;
  appName: string | null;
  bundleId: string | null;
} {
  const cached = appCache.byPid.get(pid);
  if (!cached || Date.now() - appCache.updatedAt > APP_CACHE_TTL_MS) {
    return { blocked: false, reason: null, appName: null, bundleId: null };
  }
  const extraPolicy = buildExtraPolicy(values);
  const reason = getBlockedReason({ name: cached.name, bundleId: cached.bundleId }, extraPolicy);
  return reason
    ? { blocked: true, reason, appName: cached.name, bundleId: cached.bundleId }
    : { blocked: false, reason: null, appName: cached.name, bundleId: cached.bundleId };
}

function getAllowedTempRoots(): string[] {
  const roots = new Set<string>();
  try {
    roots.add(fs.realpathSync(os.tmpdir()));
  } catch {
    roots.add(path.resolve(os.tmpdir()));
  }
  if (fs.existsSync("/tmp")) {
    try {
      roots.add(fs.realpathSync("/tmp"));
    } catch {
      roots.add("/tmp");
    }
  }
  return Array.from(roots);
}

function isInsideRoot(target: string, root: string): boolean {
  const rel = path.relative(root, target);
  return rel.length > 0 && !rel.startsWith("..") && !path.isAbsolute(rel);
}

function resolveDefaultScreenshotDir(): string {
  const uid = typeof process.getuid === "function" ? process.getuid() : null;
  const dirName = uid !== null ? `paseo-ax-computer-use-${uid}` : "paseo-ax-computer-use";
  // Prefer /tmp/<dirName> so Paseo Inline UI Image(outputPath) can read screenshots directly
  if (fs.existsSync("/tmp")) {
    const candidate = path.join("/tmp", dirName);
    try {
      fs.mkdirSync(candidate, { recursive: true, mode: 0o700 });
      const stat = fs.lstatSync(candidate);
      if (stat.isDirectory() && !stat.isSymbolicLink() && (uid === null || stat.uid === uid)) {
        try {
          fs.chmodSync(candidate, 0o700);
        } catch {
          // ignore chmod error
        }
        return candidate;
      }
    } catch {
      // fall through to os.tmpdir()
    }
  }
  const fallback = path.join(fs.realpathSync(os.tmpdir()), dirName);
  try {
    fs.mkdirSync(fallback, { recursive: true, mode: 0o700 });
  } catch {
    // ignore
  }
  return fallback;
}

function resolveSafeScreenshotPath(
  pid: number,
  ext: string,
  requestedOutputPath?: string,
): { ok: true; targetPath: string; isDefault: boolean; defaultDir: string } | { ok: false; message: string } {
  const allowedRoots = getAllowedTempRoots();
  const defaultDir = resolveDefaultScreenshotDir();

  if (!requestedOutputPath || !requestedOutputPath.trim()) {
    const rand = crypto.randomUUID().slice(0, 8);
    return {
      ok: true,
      targetPath: path.join(defaultDir, `shot-${pid}-${Date.now()}-${rand}.${ext}`),
      isDefault: true,
      defaultDir,
    };
  }

  const trimmed = requestedOutputPath.trim();
  if (trimmed.includes("\0")) {
    return { ok: false, message: "outputPath must not contain NUL bytes." };
  }

  const resolved = path.resolve(trimmed);
  let canonicalParent: string;
  try {
    let probe = path.dirname(resolved);
    while (!fs.existsSync(probe)) {
      const parent = path.dirname(probe);
      if (parent === probe) break;
      probe = parent;
    }
    const realExisting = fs.realpathSync(probe);
    canonicalParent = path.resolve(realExisting, path.relative(probe, path.dirname(resolved)));
  } catch {
    return { ok: false, message: `Invalid outputPath directory: ${requestedOutputPath}` };
  }

  const canonicalTarget = path.join(canonicalParent, path.basename(resolved));
  if (!allowedRoots.some((root) => isInsideRoot(canonicalTarget, root))) {
    return {
      ok: false,
      message: `outputPath must stay inside a temporary directory (${allowedRoots.join(" or ")}). Refusing to write to: ${canonicalTarget}`,
    };
  }

  try {
    const existing = fs.lstatSync(canonicalTarget);
    if (existing.isSymbolicLink()) {
      return {
        ok: false,
        message: `outputPath must not be a symbolic link: ${canonicalTarget}`,
      };
    }
    if (existing.isDirectory()) {
      return {
        ok: false,
        message: `outputPath must be a file path, not a directory: ${canonicalTarget}`,
      };
    }
  } catch {
    // Target does not exist yet; safe to create.
  }

  let returnPath = canonicalTarget;
  if (fs.existsSync("/tmp")) {
    try {
      const realSlashTmp = fs.realpathSync("/tmp");
      if (realSlashTmp !== "/tmp" && isInsideRoot(canonicalTarget, realSlashTmp)) {
        returnPath = path.join("/tmp", path.relative(realSlashTmp, canonicalTarget));
      }
    } catch {
      // keep canonicalTarget
    }
  }

  return { ok: true, targetPath: returnPath, isDefault: false, defaultDir };
}

function pruneOldScreenshots(dir: string) {
  try {
    if (!fs.existsSync(dir)) return;
    const entries = fs
      .readdirSync(dir)
      .map((name) => {
        const fullPath = path.join(dir, name);
        try {
          const stat = fs.lstatSync(fullPath);
          return stat.isFile() && !stat.isSymbolicLink() ? { fullPath, mtimeMs: stat.mtimeMs } : null;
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

export function createAxAgentTools(getSettings: () => AxSettings | Promise<AxSettings>): AgentToolDefinition[] {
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
      const values = await getSettings();
      const extraPolicy = buildExtraPolicy(values);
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
      windowId: z.number().int().positive().optional().describe("Optional stable CGWindowID to target a specific window."),
      windowIndex: z.number().int().min(0).optional().describe("0-based window index (default 0)."),
      maxDepth: z.number().int().min(1).max(30).optional().describe("Max AX tree depth (default 12)."),
      maxNodes: z.number().int().min(1).max(1500).optional().describe("Max returned nodes (default 250)."),
      includeAll: z
        .boolean()
        .optional()
        .describe("Include non-interactive structural nodes in addition to interactive controls."),
    }),
    async execute({ pid, windowId, windowIndex, maxDepth, maxNodes, includeAll }, { agent, signal }) {
      const values = await getSettings();
      const sec = checkWarmPidSecurityPolicy(pid, values);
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
      if (windowId !== undefined) args.push(`--window-id=${windowId}`);
      if (windowIndex !== undefined) args.push(`--window-index=${windowIndex}`);
      if (maxDepth !== undefined) args.push(`--max-depth=${maxDepth}`);
      if (maxNodes !== undefined) args.push(`--max-nodes=${maxNodes}`);
      if (includeAll) args.push("--include-all");

      const res = await execHelper(args, values, 25_000, signal);
      if (!res?.ok) {
        return toolResult(res, true);
      }

      const now = Date.now();
      pruneExpiredSnapshots(now);
      const actualWindowIndex =
        typeof res.windowIndex === "number" ? res.windowIndex : (windowIndex ?? 0);
      const actualWindowId = typeof res.windowId === "number" ? res.windowId : (windowId ?? null);
      const record: SnapshotRecord = {
        timestampMs: now,
        snapshotId: typeof res.snapshotId === "string" ? res.snapshotId : null,
        interactiveCount: typeof res.interactiveCount === "number" ? res.interactiveCount : 0,
        windowIndex: actualWindowIndex,
        windowId: actualWindowId,
      };
      lastSnapshotBySessionPid.set(`${agent.id}:${pid}`, record);
      lastSnapshotBySessionPid.set(`${agent.id}:${pid}:win:${actualWindowIndex}`, record);
      if (actualWindowId !== null) {
        lastSnapshotBySessionPid.set(`${agent.id}:${pid}:wid:${actualWindowId}`, record);
      }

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
      windowId: z.number().int().positive().optional().describe("Optional stable CGWindowID from ax_snapshot."),
      windowIndex: z.number().int().min(0).optional().describe("Optional 0-based window index."),
    }),
    async execute(
      { pid, index, type, value, deltaX, deltaY, verifyDelayMs, windowId, windowIndex },
      { agent, signal },
    ) {
      const values = await getSettings();
      const sec = checkWarmPidSecurityPolicy(pid, values);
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
        const now = Date.now();
        pruneExpiredSnapshots(now);
        const key =
          windowId !== undefined
            ? `${agent.id}:${pid}:wid:${windowId}`
            : windowIndex !== undefined
              ? `${agent.id}:${pid}:win:${windowIndex}`
              : `${agent.id}:${pid}`;
        const last = lastSnapshotBySessionPid.get(key);
        const ageMs = last ? now - last.timestampMs : Number.POSITIVE_INFINITY;
        if (!last || ageMs > SNAPSHOT_TTL_MS) {
          const winHint =
            windowId !== undefined
              ? `, windowId=${windowId}`
              : windowIndex !== undefined
                ? `, windowIndex=${windowIndex}`
                : "";
          return toolResult(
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
      if (windowId !== undefined) args.push(`--window-id=${windowId}`);
      if (windowIndex !== undefined) args.push(`--window-index=${windowIndex}`);

      const res = await execHelper(args, values, Math.max(20_000, delayMs + 15_000), signal);
      return toolResult(res, !res?.ok);
    },
  });

  const axScreenshotTool = defineAgentTool({
    name: "ax_screenshot",
    title: "AX Screenshot",
    description:
      "Capture a background window screenshot of a macOS application by PID via ScreenCaptureKit without bringing it to the foreground. Saves the compressed image locally in temp storage and returns outputPath + metadata for visual fallback inspection.",
    input: z.object({
      pid: z.number().int().positive().describe("Target application PID."),
      maxWidth: z.number().int().min(256).max(3840).optional().describe("Max image width in pixels (default 1280)."),
      quality: z.number().min(0.1).max(1.0).optional().describe("JPEG quality 0.1–1.0 (default 0.72)."),
      format: z.enum(["jpeg", "png"]).optional().describe("Output image format (default 'jpeg')."),
      windowId: z.number().int().positive().optional().describe("Optional stable CGWindowID to capture."),
      windowIndex: z.number().int().min(0).optional().describe("0-based window index (default 0)."),
      outputPath: z
        .string()
        .optional()
        .describe("Optional output path inside OS temp directory; defaults to /tmp/paseo-ax-computer-use/shot-<pid>-<ts>-<id>.<ext>."),
    }),
    async execute({ pid, maxWidth, quality, format, windowId, windowIndex, outputPath }, { agent, signal }) {
      const values = await getSettings();
      const sec = checkWarmPidSecurityPolicy(pid, values);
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
      const safePath = resolveSafeScreenshotPath(pid, ext, outputPath);
      if (!safePath.ok) {
        return toolResult(
          {
            ok: false,
            command: "screenshot",
            errorCode: "INVALID_ARGUMENTS",
            message: safePath.message,
          },
          true,
        );
      }

      try {
        fs.mkdirSync(path.dirname(safePath.targetPath), { recursive: true });
      } catch {
        // Let ax-helper surface any path write failure.
      }

      const args = [
        "screenshot",
        `--pid=${pid}`,
        `--max-width=${resolvedMaxWidth}`,
        `--quality=${resolvedQuality}`,
        `--format=${resolvedFormat}`,
        `--output=${safePath.targetPath}`,
        "--no-base64",
      ];
      if (windowId !== undefined) args.push(`--window-id=${windowId}`);
      if (windowIndex !== undefined) args.push(`--window-index=${windowIndex}`);

      const res = await execHelper(args, values, 25_000, signal);
      if (!res?.ok) {
        return toolResult(res, true);
      }

      const now = Date.now();
      pruneExpiredSnapshots(now);
      const actualWid = typeof res.windowId === "number" ? res.windowId : (windowId ?? null);
      const actualWinIdx = typeof res.windowIndex === "number" ? res.windowIndex : (windowIndex ?? null);
      const shotRec: ScreenshotRecord = {
        timestampMs: now,
        windowId: actualWid,
        windowIndex: actualWinIdx,
        width: typeof res.width === "number" ? res.width : 0,
        height: typeof res.height === "number" ? res.height : 0,
      };
      lastScreenshotBySessionPid.set(`${agent.id}:${pid}`, shotRec);
      if (actualWid !== null) {
        lastScreenshotBySessionPid.set(`${agent.id}:${pid}:wid:${actualWid}`, shotRec);
      }
      if (actualWinIdx !== null) {
        lastScreenshotBySessionPid.set(`${agent.id}:${pid}:win:${actualWinIdx}`, shotRec);
      }

      if (safePath.isDefault) {
        pruneOldScreenshots(safePath.defaultDir);
      }

      return toolResult(
        {
          ...res,
          outputPath: safePath.targetPath,
          hint: "Screenshot saved locally. Inspect the image with read_file(outputPath) or show it to the user via Inline UI Image(outputPath).",
        },
        false,
      );
    },
  });

  const axVirtualInputTool = defineAgentTool({
    name: "ax_virtual_input",
    title: "AX Virtual Input",
    description:
      "Visual fallback for custom-drawn/sparse UIs (Qt, Canvas, charts): deliver process-targeted background mouse clicks, drags, scrolls, shortcuts, or text typing via CGEvent.postToPid without moving the physical mouse cursor. Requires a recent ax_screenshot(pid) before coordinate actions.",
    input: z.object({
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
        .describe("Override click-through virtual cursor overlay (defaults to plugin setting showVirtualCursor)."),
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
        .describe("Post-action wait duration in ms (default from settings or 150ms)."),
    }),
    async execute(
      {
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
      },
      { agent, signal },
    ) {
      const values = await getSettings();
      const sec = checkWarmPidSecurityPolicy(pid, values);
      if (sec.blocked) {
        return toolResult(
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
          ? `${agent.id}:${pid}:wid:${windowId}`
          : windowIndex !== undefined
            ? `${agent.id}:${pid}:win:${windowIndex}`
            : `${agent.id}:${pid}`;
      const lastShot = lastScreenshotBySessionPid.get(shotKey);

      if (isPointerAction && values.requireScreenshotBeforeVirtualInput) {
        const ageMs = lastShot ? now - lastShot.timestampMs : Number.POSITIVE_INFINITY;
        if (!lastShot || ageMs > SNAPSHOT_TTL_MS) {
          const winHint =
            windowId !== undefined
              ? `, windowId=${windowId}`
              : windowIndex !== undefined
                ? `, windowIndex=${windowIndex}`
                : "";
          return toolResult(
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

      const delayMs = verifyDelayMs ?? values.defaultVerifyDelayMs;
      const resolvedCoordSpace = coordinateSpace ?? (isPointerAction && lastShot ? "screenshot" : "window");
      const resolvedWindowId = windowId ?? (windowIndex === undefined ? (lastShot?.windowId ?? undefined) : undefined);
      const shouldShowCursor = showCursor ?? values.showVirtualCursor;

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

      const res = await execHelper(args, values, Math.max(25_000, delayMs + 20_000), signal);
      return toolResult(res, !res?.ok);
    },
  });

  return [axListAppsTool, axSnapshotTool, axActionTool, axScreenshotTool, axVirtualInputTool];
}
