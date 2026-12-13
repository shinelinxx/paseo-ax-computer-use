import { execFile } from "node:child_process";
import fs from "node:fs";
import type { DiagnosticsCheckResult, RebuildBinaryResult } from "../shared/rpc";
import { parseCsvList, type AxSettings } from "../shared/settings";
import {
  invalidateBinaryCache,
  resolveAxHelperBinary,
  resolveBuildScriptPath,
  resolveMcpServerPath,
  resolvePluginRoot,
} from "./paths";
import { getBlockedReason, mergeExtraBlockedEnv } from "./security";

interface ExecResult {
  stdout: string;
  stderr: string;
  exitCode: number | null;
  errorMessage: string | null;
}

function runProcess(
  command: string,
  args: string[],
  options: { cwd?: string; env?: NodeJS.ProcessEnv; timeoutMs?: number } = {},
): Promise<ExecResult> {
  return new Promise((resolve) => {
    execFile(
      command,
      args,
      {
        cwd: options.cwd,
        env: options.env,
        timeout: options.timeoutMs ?? 15_000,
        maxBuffer: 8 * 1024 * 1024,
      },
      (error, stdout, stderr) => {
        if (!error) {
          resolve({
            stdout: stdout ?? "",
            stderr: stderr ?? "",
            exitCode: 0,
            errorMessage: null,
          });
          return;
        }
        const code = typeof (error as { code?: unknown }).code === "number"
          ? ((error as { code: number }).code)
          : null;
        resolve({
          stdout: stdout ?? "",
          stderr: stderr ?? "",
          exitCode: code,
          errorMessage: error.message,
        });
      },
    );
  });
}

function parseJsonSafe<T>(raw: string): T | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  try {
    return JSON.parse(trimmed) as T;
  } catch {
    const lines = trimmed.split(/\r?\n/).filter(Boolean);
    for (let i = lines.length - 1; i >= 0; i -= 1) {
      try {
        return JSON.parse(lines[i]) as T;
      } catch {
        // continue
      }
    }
    return null;
  }
}

interface SwiftPermissionsPayload {
  ok?: boolean;
  permissions?: {
    accessibility?: boolean;
    screenRecording?: boolean;
  };
  osVersion?: string;
  frontmostApp?: string | null;
  frontmostPid?: number | null;
  hint?: string | null;
  message?: string;
}

interface SwiftListAppsPayload {
  ok?: boolean;
  apps?: Array<{
    name?: string;
    bundleId?: string;
    pid?: number;
    blocked?: boolean;
    blockedReason?: string | null;
  }>;
  message?: string;
}

export async function runDiagnosticsCheck(settings?: AxSettings): Promise<DiagnosticsCheckResult> {
  const pluginRoot = resolvePluginRoot();
  const binary = resolveAxHelperBinary(pluginRoot);
  const mcpServerPath = resolveMcpServerPath(pluginRoot);
  const mcpServerExists = fs.existsSync(mcpServerPath);
  const isMacOS = process.platform === "darwin";

  if (!isMacOS) {
    return {
      platform: process.platform,
      isMacOS: false,
      binaryExists: binary.exists,
      binaryExecutable: binary.executable,
      binaryPath: binary.path,
      binarySource: binary.source,
      mcpServerPath,
      mcpServerExists,
      permissions: { accessibility: false, screenRecording: false },
      osVersion: null,
      frontmostApp: null,
      frontmostPid: null,
      visibleAppCount: 0,
      blockedAppCount: 0,
      hint: "AX Computer Use requires macOS (Darwin).",
      error: "Unsupported platform",
    };
  }

  if (!binary.exists || !binary.executable) {
    return {
      platform: process.platform,
      isMacOS: true,
      binaryExists: binary.exists,
      binaryExecutable: binary.executable,
      binaryPath: binary.path,
      binarySource: binary.source,
      mcpServerPath,
      mcpServerExists,
      permissions: { accessibility: false, screenRecording: false },
      osVersion: null,
      frontmostApp: null,
      frontmostPid: null,
      visibleAppCount: 0,
      blockedAppCount: 0,
      hint: "Swift helper binary is missing or not executable. Click Rebuild Binary to compile native/ax-helper.swift.",
      error: binary.exists ? "ax-helper is not executable" : "ax-helper binary not found",
    };
  }

  const mergedBundlesCsv = mergeExtraBlockedEnv(
    process.env.PASEO_AX_EXTRA_BLOCKED_BUNDLES,
    settings?.extraBlockedBundleIds,
  );
  const mergedNamesCsv = mergeExtraBlockedEnv(
    process.env.PASEO_AX_EXTRA_BLOCKED_NAMES,
    settings?.extraBlockedNames,
  );
  const extraBundleList = parseCsvList(mergedBundlesCsv);
  const extraNameList = parseCsvList(mergedNamesCsv);
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    PASEO_AX_EXTRA_BLOCKED_BUNDLES: mergedBundlesCsv,
    PASEO_AX_EXTRA_BLOCKED_NAMES: mergedNamesCsv,
  };

  const [permRes, appsRes] = await Promise.all([
    runProcess(binary.path, ["check-permissions"], { cwd: pluginRoot, env, timeoutMs: 10_000 }),
    runProcess(binary.path, ["list-apps"], { cwd: pluginRoot, env, timeoutMs: 10_000 }),
  ]);

  const permJson = parseJsonSafe<SwiftPermissionsPayload>(permRes.stdout);
  const appsJson = parseJsonSafe<SwiftListAppsPayload>(appsRes.stdout);

  const accessibility = Boolean(permJson?.permissions?.accessibility);
  const screenRecording = Boolean(permJson?.permissions?.screenRecording);

  let visibleAppCount = 0;
  let blockedAppCount = 0;
  if (Array.isArray(appsJson?.apps)) {
    for (const app of appsJson.apps) {
      const jsBlocked = getBlockedReason(
        { name: app.name, bundleId: app.bundleId },
        { bundleIds: extraBundleList, nameKeywords: extraNameList },
      );
      if (app.blocked || jsBlocked) {
        blockedAppCount += 1;
      } else {
        visibleAppCount += 1;
      }
    }
  }

  const errors: string[] = [];
  if (!permJson?.ok) {
    errors.push(permJson?.message || permRes.stderr.trim() || permRes.errorMessage || "check-permissions failed");
  }
  if (!appsJson?.ok) {
    errors.push(appsJson?.message || appsRes.stderr.trim() || appsRes.errorMessage || "list-apps failed");
  }
  if (!mcpServerExists) {
    errors.push(`MCP server script not found at ${mcpServerPath}`);
  }

  return {
    platform: process.platform,
    isMacOS: true,
    binaryExists: binary.exists,
    binaryExecutable: binary.executable,
    binaryPath: binary.path,
    binarySource: binary.source,
    mcpServerPath,
    mcpServerExists,
    permissions: {
      accessibility,
      screenRecording,
    },
    osVersion: permJson?.osVersion ?? null,
    frontmostApp: permJson?.frontmostApp ?? null,
    frontmostPid: typeof permJson?.frontmostPid === "number" ? permJson.frontmostPid : null,
    visibleAppCount,
    blockedAppCount,
    hint: permJson?.hint ?? null,
    error: errors.length > 0 ? errors.join(" | ") : null,
  };
}

let inFlightRebuild: Promise<RebuildBinaryResult> | null = null;

async function executeRebuildBinary(): Promise<RebuildBinaryResult> {
  const pluginRoot = resolvePluginRoot();
  if (process.platform !== "darwin") {
    return {
      ok: false,
      output: "ax-helper can only be compiled on macOS (Darwin).",
      binaryPath: null,
    };
  }

  const scriptPath = resolveBuildScriptPath(pluginRoot);
  if (!fs.existsSync(scriptPath)) {
    return {
      ok: false,
      output: `Build script not found: ${scriptPath}`,
      binaryPath: null,
    };
  }

  const res = await runProcess("/bin/bash", [scriptPath, "--force"], {
    cwd: pluginRoot,
    env: process.env,
    timeoutMs: 120_000,
  });

  invalidateBinaryCache();
  const combined = [res.stdout.trim(), res.stderr.trim()].filter(Boolean).join("\n");
  const binary = resolveAxHelperBinary(pluginRoot);
  const ok = res.exitCode === 0 && binary.executable;

  return {
    ok,
    output: combined || (ok ? "Built ax-helper successfully." : (res.errorMessage ?? "Build failed.")),
    binaryPath: binary.executable ? binary.path : null,
  };
}

export function runRebuildBinary(): Promise<RebuildBinaryResult> {
  if (!inFlightRebuild) {
    inFlightRebuild = executeRebuildBinary().finally(() => {
      inFlightRebuild = null;
    });
  }
  return inFlightRebuild;
}
