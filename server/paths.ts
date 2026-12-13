import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

export type BinarySource = "env" | "local" | "cache" | "missing";

export interface ResolvedBinary {
  path: string;
  exists: boolean;
  executable: boolean;
  source: BinarySource;
}

function isFile(filePath: string): boolean {
  try {
    return fs.statSync(filePath).isFile();
  } catch {
    return false;
  }
}

export function isExecutableFile(filePath: string): boolean {
  try {
    fs.accessSync(filePath, fs.constants.X_OK);
    return fs.statSync(filePath).isFile();
  } catch {
    return false;
  }
}

function isMatchingPluginRoot(dir: string): boolean {
  const manifestPath = path.join(dir, "paseo-plugin.json");
  if (!isFile(manifestPath)) return false;
  try {
    const parsed = JSON.parse(fs.readFileSync(manifestPath, "utf8")) as { id?: unknown };
    if (typeof parsed.id === "string") {
      return parsed.id === "paseo-ax-computer-use";
    }
  } catch {
    // Fall through to structural check only when manifest cannot be parsed.
  }
  return isFile(path.join(dir, "mcp", "server.mjs")) && isFile(path.join(dir, "native", "ax-helper.swift"));
}

function walkUpForPluginRoot(startDir: string, maxDepth: number): string | null {
  let current = path.resolve(startDir);
  for (let depth = 0; depth <= maxDepth; depth += 1) {
    if (isMatchingPluginRoot(current)) {
      return current;
    }
    const parent = path.dirname(current);
    if (parent === current) break;
    current = parent;
  }
  return null;
}

let cachedPluginRoot: string | null = null;
let cachedBinary: ResolvedBinary | null = null;

export function invalidateBinaryCache(): void {
  cachedPluginRoot = null;
  cachedBinary = null;
}

export function resolvePluginRoot(): string {
  const envDir = process.env.PASEO_AX_PLUGIN_DIR?.trim();
  if (envDir && isMatchingPluginRoot(envDir)) {
    return path.resolve(envDir);
  }

  try {
    const moduleDir = path.dirname(fileURLToPath(import.meta.url));
    const fromModule = walkUpForPluginRoot(moduleDir, 5);
    if (fromModule) return fromModule;
  } catch {
    // Ignore and fall back to cwd.
  }

  const fromCwd = walkUpForPluginRoot(process.cwd(), 3);
  if (fromCwd) return fromCwd;

  const standardLocalDir = path.join(os.homedir(), ".local", "share", "paseo-plugins", "paseo-ax-computer-use");
  if (isMatchingPluginRoot(standardLocalDir)) {
    return standardLocalDir;
  }

  try {
    return path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  } catch {
    return process.cwd();
  }
}

export function getCachedPluginRoot(): string {
  if (!cachedPluginRoot) {
    cachedPluginRoot = resolvePluginRoot();
  }
  return cachedPluginRoot;
}

export function getCachedAxHelperBinary(): ResolvedBinary {
  if (cachedBinary && cachedBinary.executable) {
    return cachedBinary;
  }
  const resolved = resolveAxHelperBinary(getCachedPluginRoot());
  if (resolved.executable) {
    cachedBinary = resolved;
  }
  return resolved;
}

function compareSemverDesc(a: string, b: string): number {
  const pa = a.replace(/^v/, "").split(".").map((n) => Number.parseInt(n, 10) || 0);
  const pb = b.replace(/^v/, "").split(".").map((n) => Number.parseInt(n, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i += 1) {
    const diff = (pb[i] ?? 0) - (pa[i] ?? 0);
    if (diff !== 0) return diff;
  }
  return b.localeCompare(a);
}

export function resolveNodeCommand(): { command: string; extraEnv?: Record<string, string> } {
  const execBase = path.basename(process.execPath).toLowerCase();
  if (execBase === "node" || execBase === "node.exe") {
    return { command: process.execPath };
  }

  const candidates: string[] = [];
  const envPath = process.env.PATH ?? "";
  for (const dir of envPath.split(path.delimiter)) {
    if (dir) {
      candidates.push(path.join(dir, "node"));
    }
  }

  const home = os.homedir();
  candidates.push(
    "/opt/homebrew/bin/node",
    "/usr/local/bin/node",
    "/usr/bin/node",
    path.join(home, ".volta", "bin", "node"),
    path.join(home, ".local", "share", "mise", "shims", "node"),
    path.join(home, ".asdf", "shims", "node"),
    path.join(home, ".nodenv", "shims", "node"),
    path.join(home, ".fnm", "current", "bin", "node"),
  );

  // Also inspect nvm installations (pick newest semver first)
  const nvmDir = path.join(home, ".nvm", "versions", "node");
  try {
    if (fs.existsSync(nvmDir)) {
      const versions = fs.readdirSync(nvmDir).sort(compareSemverDesc);
      for (const ver of versions) {
        candidates.push(path.join(nvmDir, ver, "bin", "node"));
      }
    }
  } catch {
    // Ignore nvm probe failures
  }

  for (const candidate of candidates) {
    if (isExecutableFile(candidate)) {
      return { command: candidate };
    }
  }
  return { command: "node" };
}

export function resolveMcpServerPath(pluginRoot = resolvePluginRoot()): string {
  return path.join(pluginRoot, "mcp", "server.mjs");
}

export function resolveBuildScriptPath(pluginRoot = resolvePluginRoot()): string {
  return path.join(pluginRoot, "scripts", "build-swift.sh");
}

export function resolveAxHelperBinary(pluginRoot = resolvePluginRoot()): ResolvedBinary {
  const envPath = process.env.PASEO_AX_HELPER_BIN?.trim();
  const localPath = path.join(pluginRoot, "bin", "ax-helper");
  const cachePath = path.join(os.homedir(), ".cache", "paseo-ax-computer-use", "ax-helper");

  const candidates: Array<{ path: string; source: Exclude<BinarySource, "missing"> }> = [];
  if (envPath) {
    candidates.push({ path: path.resolve(envPath), source: "env" });
  }
  candidates.push({ path: localPath, source: "local" });
  candidates.push({ path: cachePath, source: "cache" });

  for (const candidate of candidates) {
    if (isExecutableFile(candidate.path)) {
      return {
        path: candidate.path,
        exists: true,
        executable: true,
        source: candidate.source,
      };
    }
  }

  for (const candidate of candidates) {
    if (isFile(candidate.path)) {
      return {
        path: candidate.path,
        exists: true,
        executable: false,
        source: candidate.source,
      };
    }
  }

  return {
    path: envPath ? path.resolve(envPath) : localPath,
    exists: false,
    executable: false,
    source: "missing",
  };
}
