#!/usr/bin/env node
/**
 * Paseo AX Computer Use — Real-Machine End-to-End Self-Test Suite (TC-01 ~ TC-10)
 *
 * Pure Node.js ESM with zero external dependencies.
 * Guarantees non-intrusive background execution:
 *   - Never steals foreground focus from the user
 *   - Never moves the physical mouse cursor
 *   - Automatically closes temporary test documents/windows and removes temp files in finally{}
 *
 * Usage:
 *   node scripts/self-test.mjs [--json <reportPath>] [--host <paseoHost>] [--skip-plugin-check]
 */

import { execFile, spawn } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PLUGIN_DIR = path.resolve(__dirname, "..");
const BIN_PATH = path.join(PLUGIN_DIR, "bin", "ax-helper");
const CACHE_BIN_PATH = path.join(os.homedir(), ".cache", "paseo-ax-computer-use", "ax-helper");
const MCP_SERVER_PATH = path.join(PLUGIN_DIR, "mcp", "server.mjs");
const PLUGIN_ID = "paseo-ax-computer-use";

// ---------------------------------------------------------------------------
// CLI Argument Parsing
// ---------------------------------------------------------------------------

function parseCliArgs(argv) {
  const opts = {
    jsonPath: null,
    host: null,
    skipPluginCheck: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--json" && argv[i + 1]) {
      opts.jsonPath = argv[++i];
    } else if (arg.startsWith("--json=")) {
      opts.jsonPath = arg.slice("--json=".length);
    } else if (arg === "--host" && argv[i + 1]) {
      opts.host = argv[++i];
    } else if (arg.startsWith("--host=")) {
      opts.host = arg.slice("--host=".length);
    } else if (arg === "--skip-plugin-check") {
      opts.skipPluginCheck = true;
    } else if (arg === "-h" || arg === "--help") {
      console.log(
        "Usage: node scripts/self-test.mjs [--json <reportPath>] [--host <paseoHost>] [--skip-plugin-check]"
      );
      process.exit(0);
    }
  }
  return opts;
}

const CLI = parseCliArgs(process.argv.slice(2));

// ---------------------------------------------------------------------------
// Process & File Helpers
// ---------------------------------------------------------------------------

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function execFileAsync(command, args = [], options = {}) {
  return new Promise((resolve) => {
    execFile(
      command,
      args,
      {
        cwd: options.cwd ?? PLUGIN_DIR,
        env: options.env ? { ...process.env, ...options.env } : process.env,
        timeout: options.timeout ?? 25000,
        maxBuffer: options.maxBuffer ?? 20 * 1024 * 1024,
      },
      (error, stdout, stderr) => {
        const code = error ? (typeof error.code === "number" ? error.code : 1) : 0;
        resolve({
          code,
          stdout: String(stdout ?? ""),
          stderr: String(stderr ?? ""),
          error: error ?? null,
        });
      }
    );
  });
}

function parseJsonOutput(raw) {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  try {
    return JSON.parse(trimmed);
  } catch {
    // Try last non-empty line in case of extraneous warnings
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

async function runAxHelper(args, options = {}) {
  const res = await execFileAsync(BIN_PATH, args, options);
  return {
    ...res,
    json: parseJsonOutput(res.stdout),
  };
}

function sha256File(filePath) {
  const hash = crypto.createHash("sha256");
  hash.update(fs.readFileSync(filePath));
  return hash.digest("hex");
}

function isValidJpegBuffer(buf) {
  return Buffer.isBuffer(buf) && buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff;
}

function assert(condition, message) {
  if (!condition) {
    throw new Error(message);
  }
}

// ---------------------------------------------------------------------------
// Minimal Stdio MCP JSON-RPC 2.0 Client (zero dependencies)
// ---------------------------------------------------------------------------

class McpStdioClient {
  constructor(serverPath, extraEnv = {}) {
    this.serverPath = serverPath;
    this.extraEnv = extraEnv;
    this.proc = null;
    this.nextId = 1;
    this.pending = new Map();
    this.stdoutBuffer = "";
    this.stderrChunks = [];
    this.closed = false;
  }

  start() {
    this.proc = spawn(process.execPath, [this.serverPath], {
      cwd: PLUGIN_DIR,
      env: { ...process.env, ...this.extraEnv },
      stdio: ["pipe", "pipe", "pipe"],
    });

    this.proc.stdout.setEncoding("utf8");
    this.proc.stdout.on("data", (chunk) => {
      this.stdoutBuffer += chunk;
      let nlIndex = this.stdoutBuffer.indexOf("\n");
      while (nlIndex !== -1) {
        const line = this.stdoutBuffer.slice(0, nlIndex).trim();
        this.stdoutBuffer = this.stdoutBuffer.slice(nlIndex + 1);
        if (line) {
          this.#handleLine(line);
        }
        nlIndex = this.stdoutBuffer.indexOf("\n");
      }
    });

    this.proc.stderr.setEncoding("utf8");
    this.proc.stderr.on("data", (chunk) => {
      this.stderrChunks.push(chunk);
    });

    this.proc.on("exit", (code, signal) => {
      this.closed = true;
      const errMsg = `MCP server exited prematurely (code=${code}, signal=${signal}). stderr: ${this.stderrChunks
        .join("")
        .slice(-500)}`;
      for (const [, pending] of this.pending.entries()) {
        clearTimeout(pending.timer);
        pending.reject(new Error(errMsg));
      }
      this.pending.clear();
    });
  }

  #handleLine(line) {
    let msg;
    try {
      msg = JSON.parse(line);
    } catch {
      return;
    }
    if (msg && Object.prototype.hasOwnProperty.call(msg, "id") && this.pending.has(msg.id)) {
      const entry = this.pending.get(msg.id);
      this.pending.delete(msg.id);
      clearTimeout(entry.timer);
      if (msg.error) {
        entry.resolve({ rpcError: msg.error, result: null });
      } else {
        entry.resolve({ rpcError: null, result: msg.result });
      }
    }
  }

  request(method, params = {}, timeoutMs = 25000) {
    if (!this.proc || this.closed) {
      return Promise.reject(new Error("MCP server process is not running"));
    }
    const id = this.nextId++;
    const payload = JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n";
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(
          new Error(
            `MCP request '${method}' timed out after ${timeoutMs}ms. stderr: ${this.stderrChunks
              .join("")
              .slice(-400)}`
          )
        );
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      this.proc.stdin.write(payload);
    });
  }

  notify(method, params = {}) {
    if (!this.proc || this.closed) return;
    const payload = JSON.stringify({ jsonrpc: "2.0", method, params }) + "\n";
    this.proc.stdin.write(payload);
  }

  async initialize() {
    this.start();
    const res = await this.request("initialize", {
      protocolVersion: "2024-11-05",
      capabilities: {},
      clientInfo: { name: "paseo-ax-selftest", version: "1.0.0" },
    });
    assert(!res.rpcError, `MCP initialize error: ${JSON.stringify(res.rpcError)}`);
    this.notify("notifications/initialized", {});
    return res.result;
  }

  async listTools() {
    const res = await this.request("tools/list", {});
    assert(!res.rpcError, `MCP tools/list error: ${JSON.stringify(res.rpcError)}`);
    return res.result?.tools ?? [];
  }

  async callTool(name, args = {}) {
    const res = await this.request("tools/call", { name, arguments: args });
    if (res.rpcError) {
      return {
        rpcError: res.rpcError,
        isError: true,
        content: [],
        text: JSON.stringify(res.rpcError),
        json: res.rpcError,
        image: null,
      };
    }
    const result = res.result ?? {};
    const content = Array.isArray(result.content) ? result.content : [];
    const textBlock = content.find((c) => c && c.type === "text");
    const imageBlock = content.find((c) => c && c.type === "image");
    const rawText = textBlock?.text ?? "";
    const parsed = parseJsonOutput(rawText);
    return {
      rpcError: null,
      isError: Boolean(result.isError),
      content,
      text: rawText,
      json: parsed,
      image: imageBlock ?? null,
    };
  }

  async close() {
    if (!this.proc || this.closed) return;
    this.closed = true;
    try {
      this.proc.stdin.end();
    } catch {
      // ignore
    }
    await sleep(120);
    if (this.proc && !this.proc.killed) {
      try {
        this.proc.kill("SIGTERM");
      } catch {
        // ignore
      }
    }
  }
}

// ---------------------------------------------------------------------------
// Test Runner State & Shared Context
// ---------------------------------------------------------------------------

const results = [];
const state = {
  permissionsOk: false,
  apps: [],
  frontmostBefore: null,
  frontmostAppBefore: null,
  textEditWasRunning: false,
  textEditPid: null,
  textEditWindowIndex: 0,
  textEditWindowId: null,
  textEditTmpFile: null,
  textEditTmpBase: null,
  textAreaIndex: null,
  scrollAreaIndex: null,
  screenshotTmpFile: null,
  calcWasRunning: false,
  calcPid: null,
};

async function runTestCase(id, name, fn, { skipIf = null } = {}) {
  const start = Date.now();
  if (skipIf) {
    results.push({ id, name, status: "SKIP", durationMs: 0, detail: skipIf });
    return;
  }
  try {
    const detail = await fn();
    results.push({
      id,
      name,
      status: "PASS",
      durationMs: Date.now() - start,
      detail: detail || "OK",
    });
  } catch (err) {
    results.push({
      id,
      name,
      status: "FAIL",
      durationMs: Date.now() - start,
      detail: err instanceof Error ? err.message : String(err),
    });
  }
}

async function getFrontmostSnapshot() {
  const res = await runAxHelper(["check-permissions"]);
  return {
    pid: res.json?.frontmostPid ?? null,
    app: res.json?.frontmostApp ?? null,
  };
}

function isSafePressableButton(el) {
  if (!el || el.role !== "AXButton" || !el.enabled) return false;
  const unsafeSubroles = new Set([
    "AXCloseButton",
    "AXMinimizeButton",
    "AXFullScreenButton",
    "AXZoomButton",
  ]);
  if (el.subrole && unsafeSubroles.has(el.subrole)) return false;
  const label = `${el.label ?? ""} ${el.title ?? ""} ${el.description ?? ""}`.toLowerCase();
  if (/(close|minimize|zoom|full\s*screen|关闭|最小化|全屏)/i.test(label)) return false;
  return true;
}

function findCalcButton(elements, patterns) {
  return elements.find((el) => {
    if (!isSafePressableButton(el)) return false;
    const candidates = [el.title, el.description, el.label, el.identifier]
      .filter((v) => typeof v === "string" && v.trim().length > 0)
      .map((v) => v.trim().toLowerCase());
    return patterns.some((pat) => candidates.includes(pat));
  });
}

// ---------------------------------------------------------------------------
// Main QA Suite
// ---------------------------------------------------------------------------

async function main() {
  const ts = Date.now();
  state.textEditTmpBase = `paseo-ax-selftest-${ts}.txt`;
  state.textEditTmpFile = path.join(os.tmpdir(), state.textEditTmpBase);
  state.screenshotTmpFile = path.join(os.tmpdir(), `paseo-ax-selftest-${ts}.jpg`);

  try {
    // -----------------------------------------------------------------------
    // TC-01: Environment & Binary Cache
    // -----------------------------------------------------------------------
    await runTestCase("TC-01", "Environment & Binary Cache", async () => {
      assert(process.platform === "darwin", `Expected macOS (darwin), got ${process.platform}`);

      const swiftCheck = await execFileAsync("swiftc", ["--version"]);
      assert(
        swiftCheck.code === 0,
        "swiftc not available. Install Xcode Command Line Tools: xcode-select --install"
      );

      assert(fs.existsSync(BIN_PATH), `Binary missing: ${BIN_PATH}. Run ./scripts/build-swift.sh`);
      fs.accessSync(BIN_PATH, fs.constants.X_OK);

      assert(
        fs.existsSync(CACHE_BIN_PATH),
        `Cached binary missing: ${CACHE_BIN_PATH}. Run ./scripts/build-swift.sh`
      );

      const localHash = sha256File(BIN_PATH);
      const cacheHash = sha256File(CACHE_BIN_PATH);
      assert(
        localHash === cacheHash,
        `SHA256 mismatch between local bin (${localHash.slice(0, 12)}) and cache (${cacheHash.slice(0, 12)})`
      );

      return `swiftc OK, bin/ax-helper & cache SHA256 match (${localHash.slice(0, 12)})`;
    });

    // -----------------------------------------------------------------------
    // TC-02: macOS Permissions
    // -----------------------------------------------------------------------
    await runTestCase("TC-02", "macOS Permissions", async () => {
      const res = await runAxHelper(["check-permissions"]);
      assert(res.code === 0 && res.json?.ok === true, `check-permissions failed: ${res.stdout || res.stderr}`);

      const ax = Boolean(res.json.permissions?.accessibility);
      const sr = Boolean(res.json.permissions?.screenRecording);
      state.frontmostBefore = res.json.frontmostPid ?? null;
      state.frontmostAppBefore = res.json.frontmostApp ?? null;

      const missing = [];
      if (!ax) {
        missing.push(
          'Accessibility=false -> 打开「系统设置 → 隐私与安全性 → 辅助功能」勾选 Paseo/终端 (open "x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility")'
        );
      }
      if (!sr) {
        missing.push(
          'ScreenRecording=false -> 打开「系统设置 → 隐私与安全性 → 屏幕录制」勾选 Paseo/终端并重启 (open "x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture")'
        );
      }
      assert(missing.length === 0, missing.join(" | "));
      state.permissionsOk = true;
      return `accessibility=true, screenRecording=true (frontmost: ${state.frontmostAppBefore ?? "unknown"} pid=${state.frontmostBefore})`;
    });

    // -----------------------------------------------------------------------
    // TC-03: list-apps Discovery
    // -----------------------------------------------------------------------
    await runTestCase("TC-03", "list-apps Discovery", async () => {
      const res = await runAxHelper(["list-apps"]);
      assert(res.code === 0 && res.json?.ok === true, `list-apps failed: ${res.stdout || res.stderr}`);
      assert(Array.isArray(res.json.apps) && res.json.apps.length > 0, "Expected non-empty apps array");

      for (const app of res.json.apps) {
        assert(typeof app.name === "string" && app.name.length > 0, "App entry missing valid name");
        assert(typeof app.bundleId === "string", "App entry missing bundleId string");
        assert(typeof app.pid === "number" && app.pid > 0, "App entry missing positive pid");
        assert(typeof app.isActive === "boolean", "App entry missing boolean isActive");
        assert(typeof app.blocked === "boolean", "App entry missing boolean blocked");
      }

      state.apps = res.json.apps;
      state.textEditWasRunning = state.apps.some((a) => a.bundleId === "com.apple.TextEdit");
      state.calcWasRunning = state.apps.some((a) => a.bundleId === "com.apple.calculator");
      const blockedCount = state.apps.filter((a) => a.blocked).length;
      return `${state.apps.length} running apps discovered (${blockedCount} blocked by policy)`;
    });

    // -----------------------------------------------------------------------
    // TC-04: Security Blacklist (Swift Layer)
    // -----------------------------------------------------------------------
    await runTestCase(
      "TC-04",
      "Security Blacklist (Swift Layer)",
      async () => {
        const finder =
          state.apps.find((a) => a.bundleId.toLowerCase() === "com.apple.finder") ??
          state.apps.find((a) => !a.blocked && a.bundleId);
        assert(finder, "No running app with bundleId available to test PASEO_AX_EXTRA_BLOCKED_BUNDLES");

        const blockEnv = { PASEO_AX_EXTRA_BLOCKED_BUNDLES: finder.bundleId };

        const snapRes = await runAxHelper(["snapshot", "--pid", String(finder.pid)], { env: blockEnv });
        assert(
          snapRes.json?.ok === false && snapRes.json?.errorCode === "APP_BLOCKED",
          `Expected APP_BLOCKED on snapshot, got: ${snapRes.stdout}`
        );

        const actRes = await runAxHelper(
          ["action", "--pid", String(finder.pid), "--index", "1", "--type", "press"],
          { env: blockEnv }
        );
        assert(
          actRes.json?.ok === false && actRes.json?.errorCode === "APP_BLOCKED",
          `Expected APP_BLOCKED on action, got: ${actRes.stdout}`
        );

        const shotRes = await runAxHelper(
          ["screenshot", "--pid", String(finder.pid), "--no-base64"],
          { env: blockEnv }
        );
        assert(
          shotRes.json?.ok === false && shotRes.json?.errorCode === "APP_BLOCKED",
          `Expected APP_BLOCKED on screenshot, got: ${shotRes.stdout}`
        );

        let liveInfo = "";
        const liveBlocked = state.apps.find((a) => a.blocked);
        if (liveBlocked) {
          const liveSnap = await runAxHelper(["snapshot", "--pid", String(liveBlocked.pid)]);
          assert(
            liveSnap.json?.ok === false && liveSnap.json?.errorCode === "APP_BLOCKED",
            `Expected APP_BLOCKED on live blocked app ${liveBlocked.name}, got: ${liveSnap.stdout}`
          );
          liveInfo = ` + live blocked app (${liveBlocked.name})`;
        }

        return `APP_BLOCKED enforced on snapshot/action/screenshot via ${finder.bundleId}${liveInfo}`;
      },
      { skipIf: !state.permissionsOk ? "Skipped: macOS permissions not granted (TC-02 failed)" : null }
    );

    // -----------------------------------------------------------------------
    // TC-05: Background App Lifecycle + Snapshot (No Focus Stealing)
    // -----------------------------------------------------------------------
    await runTestCase(
      "TC-05",
      "Background App Lifecycle + Snapshot",
      async () => {
        // Generate 80 lines so TextEdit opens with a guaranteed scrollable vertical scrollbar
        const initialLines = Array.from(
          { length: 80 },
          (_, i) => `Line ${String(i + 1).padStart(2, "0")}: Paseo AX Computer Use background self-test (${ts})`
        );
        fs.writeFileSync(state.textEditTmpFile, initialLines.join("\n"), "utf8");

        const beforeFocus = await getFrontmostSnapshot();
        state.frontmostBefore = beforeFocus.pid;
        state.frontmostAppBefore = beforeFocus.app;

        // Open in background (-g: do not bring application to foreground)
        const openRes = await execFileAsync("open", ["-g", "-a", "TextEdit", state.textEditTmpFile]);
        assert(openRes.code === 0, `Failed to launch background TextEdit: ${openRes.stderr}`);

        // Poll up to 6s for TextEdit window with our temp document
        let snapshotJson = null;
        const deadline = Date.now() + 6000;
        while (Date.now() < deadline) {
          const appsRes = await runAxHelper(["list-apps"]);
          const teApp = appsRes.json?.apps?.find((a) => a.bundleId === "com.apple.TextEdit");
          if (teApp) {
            state.textEditPid = teApp.pid;
            const probe = await runAxHelper(["snapshot", "--pid", String(teApp.pid), "--max-depth", "12"]);
            if (probe.code === 0 && probe.json?.ok) {
              const winList = Array.isArray(probe.json.windows) ? probe.json.windows : [];
              const matchingWin = winList.find(
                (w) => typeof w.title === "string" && w.title.includes(state.textEditTmpBase)
              );
              const targetIdx = matchingWin ? matchingWin.index : probe.json.windowIndex ?? 0;
              if (targetIdx !== probe.json.windowIndex) {
                const targeted = await runAxHelper([
                  "snapshot",
                  "--pid",
                  String(teApp.pid),
                  "--window-index",
                  String(targetIdx),
                  "--max-depth",
                  "12",
                ]);
                if (targeted.code === 0 && targeted.json?.ok) {
                  state.textEditWindowIndex = targetIdx;
                  snapshotJson = targeted.json;
                }
              } else {
                state.textEditWindowIndex = targetIdx;
                snapshotJson = probe.json;
              }

              const hasTextArea = snapshotJson?.elements?.some(
                (e) => e.role === "AXTextArea" && e.settableValue === true
              );
              if (hasTextArea) {
                break;
              }
            }
          }
          await sleep(250);
        }

        assert(state.textEditPid, "TextEdit did not start in background within timeout");
        assert(snapshotJson && snapshotJson.ok === true, "Failed to snapshot background TextEdit window");

        const afterFocus = await getFrontmostSnapshot();
        assert(
          afterFocus.pid === beforeFocus.pid,
          `Focus stolen! frontmost changed from ${beforeFocus.app}(${beforeFocus.pid}) to ${afterFocus.app}(${afterFocus.pid})`
        );
        assert(snapshotJson.focusPreserved === true, "snapshot reported focusPreserved !== true");
        assert(snapshotJson.mousePreserved === true, "snapshot reported mousePreserved !== true");
        assert(typeof snapshotJson.windowId === "number" && snapshotJson.windowId > 0, "snapshot missing valid windowId");
        assert(typeof snapshotJson.contentInteractiveCount === "number", "snapshot missing contentInteractiveCount");
        state.textEditWindowId = snapshotJson.windowId;

        const textArea = snapshotJson.elements.find(
          (e) => e.role === "AXTextArea" && e.settableValue === true
        );
        assert(textArea, `No settable AXTextArea found in TextEdit snapshot (${snapshotJson.elements.length} nodes)`);
        state.textAreaIndex = textArea.index;

        const scrollArea = snapshotJson.elements.find((e) => e.role === "AXScrollArea");
        state.scrollAreaIndex = scrollArea ? scrollArea.index : textArea.index;

        return `pid=${state.textEditPid} win=${state.textEditWindowIndex} wid=${state.textEditWindowId} nodes=${snapshotJson.interactiveCount}(content=${snapshotJson.contentInteractiveCount}) AXTextArea=#${state.textAreaIndex} focus/mouse preserved`;
      },
      { skipIf: !state.permissionsOk ? "Skipped: macOS permissions not granted (TC-02 failed)" : null }
    );

    // -----------------------------------------------------------------------
    // TC-06: Background action (set-value, scroll, press) + 150ms Verification
    // -----------------------------------------------------------------------
    await runTestCase(
      "TC-06",
      "Background Actions (set-value, scroll, press)",
      async () => {
        // 6a. set-value on background TextEdit AXTextArea
        const updatedLines = [
          `Paseo AX Self-Test Updated ${ts}`,
          ...Array.from(
            { length: 79 },
            (_, i) => `Updated Line ${String(i + 2).padStart(2, "0")}: verified in background without focus steal`
          ),
        ];
        const updatedPayload = updatedLines.join("\n");

        const setRes = await runAxHelper([
          "action",
          "--pid",
          String(state.textEditPid),
          "--window-index",
          String(state.textEditWindowIndex),
          "--index",
          String(state.textAreaIndex),
          "--type",
          "set-value",
          "--value",
          updatedPayload,
          "--verify-delay-ms",
          "150",
        ]);
        assert(setRes.code === 0 && setRes.json?.ok === true, `set-value failed: ${setRes.stdout || setRes.stderr}`);
        assert(setRes.json.verified === true, `set-value verified !== true: ${JSON.stringify(setRes.json.after)}`);
        assert(
          Array.isArray(setRes.json.changedFields) && setRes.json.changedFields.includes("value"),
          `Expected changedFields to include 'value', got ${JSON.stringify(setRes.json.changedFields)}`
        );
        assert(setRes.json.focusPreserved === true, "set-value stole foreground focus");
        assert(setRes.json.mousePreserved === true, "set-value moved mouse cursor");

        // 6b. scroll on background TextEdit
        const scrollRes = await runAxHelper([
          "action",
          "--pid",
          String(state.textEditPid),
          "--window-index",
          String(state.textEditWindowIndex),
          "--index",
          String(state.scrollAreaIndex),
          "--type",
          "scroll",
          "--delta-y",
          "3",
          "--verify-delay-ms",
          "150",
        ]);
        assert(
          scrollRes.code === 0 && scrollRes.json?.ok === true,
          `scroll failed: ${scrollRes.stdout || scrollRes.stderr}`
        );
        assert(scrollRes.json.focusPreserved === true, "scroll stole foreground focus");
        assert(scrollRes.json.mousePreserved === true, "scroll moved mouse cursor");

        // 6b2. Horizontal-only scroll must NOT secretly apply default deltaY=3
        const horizRes = await runAxHelper([
          "action",
          "--pid",
          String(state.textEditPid),
          "--window-index",
          String(state.textEditWindowIndex),
          "--index",
          String(state.scrollAreaIndex),
          "--type",
          "scroll",
          "--delta-x",
          "1",
          "--verify-delay-ms",
          "80",
        ]);
        if (horizRes.json?.beforeScroll?.vertical != null && horizRes.json?.afterScroll?.vertical != null) {
          assert(
            Math.abs(horizRes.json.afterScroll.vertical - horizRes.json.beforeScroll.vertical) < 0.001,
            `Horizontal-only scroll unexpectedly moved vertical scrollbar: ${horizRes.json.beforeScroll.vertical} -> ${horizRes.json.afterScroll.vertical}`
          );
        }

        // 6c. press in background using Calculator (zero focus stealing)
        let pressSummary = "press=skipped";
        const focusBeforeCalc = await getFrontmostSnapshot();
        const openCalc = await execFileAsync("open", ["-g", "-a", "Calculator"]);
        if (openCalc.code === 0) {
          let calcSnap = null;
          const calcDeadline = Date.now() + 5000;
          while (Date.now() < calcDeadline) {
            const appsRes = await runAxHelper(["list-apps"]);
            const calcApp = appsRes.json?.apps?.find((a) => a.bundleId === "com.apple.calculator");
            if (calcApp) {
              state.calcPid = calcApp.pid;
              const snap = await runAxHelper(["snapshot", "--pid", String(calcApp.pid), "--max-depth", "12"]);
              if (snap.code === 0 && snap.json?.ok && snap.json.elements.some((e) => isSafePressableButton(e))) {
                calcSnap = snap.json;
                break;
              }
            }
            await sleep(250);
          }

          if (calcSnap && state.calcPid) {
            const focusAfterCalc = await getFrontmostSnapshot();
            assert(
              focusAfterCalc.pid === focusBeforeCalc.pid,
              `Background Calculator launch stole focus (${focusBeforeCalc.app} -> ${focusAfterCalc.app})`
            );

            const calcSequence = [
              ["7", "seven"],
              ["+", "add", "plus", "加"],
              ["5", "five"],
              ["=", "equals", "equal", "等于"],
            ];
            const hasFullSequence = calcSequence.every((pats) => Boolean(findCalcButton(calcSnap.elements, pats)));

            if (hasFullSequence) {
              let sawDelta = false;
              let currentCalcSnap = calcSnap;
              for (let stepIdx = 0; stepIdx < calcSequence.length; stepIdx += 1) {
                if (stepIdx > 0) {
                  const refreshed = await runAxHelper([
                    "snapshot",
                    "--pid",
                    String(state.calcPid),
                    "--max-depth",
                    "12",
                  ]);
                  if (refreshed.code === 0 && refreshed.json?.ok) {
                    currentCalcSnap = refreshed.json;
                  }
                }
                const btn = findCalcButton(currentCalcSnap.elements, calcSequence[stepIdx]);
                assert(btn, `Calculator button not found for step ${stepIdx + 1} (${calcSequence[stepIdx].join("/")})`);
                const pressRes = await runAxHelper([
                  "action",
                  "--pid",
                  String(state.calcPid),
                  "--index",
                  String(btn.index),
                  "--type",
                  "press",
                  "--verify-delay-ms",
                  "150",
                ]);
                assert(
                  pressRes.code === 0 && pressRes.json?.ok === true,
                  `Calculator press(${btn.label}) failed: ${pressRes.stdout}`
                );
                assert(pressRes.json.focusPreserved === true, "Calculator press stole focus");
                assert(pressRes.json.mousePreserved === true, "Calculator press moved mouse");
                if (
                  (Array.isArray(pressRes.json.staticTextsDelta) && pressRes.json.staticTextsDelta.length > 0) ||
                  (Array.isArray(pressRes.json.changedFields) && pressRes.json.changedFields.length > 0)
                ) {
                  sawDelta = true;
                }
              }
              pressSummary = `press(Calculator 7+5= OK, delta=${sawDelta})`;
            } else {
              const btn7 = findCalcButton(calcSnap.elements, ["7", "seven"]);
              const fallbackBtn = btn7 ?? calcSnap.elements.find((e) => isSafePressableButton(e));
              assert(fallbackBtn, "No safe AXButton found in Calculator");
              const pressRes = await runAxHelper([
                "action",
                "--pid",
                String(state.calcPid),
                "--index",
                String(fallbackBtn.index),
                "--type",
                "press",
                "--verify-delay-ms",
                "150",
              ]);
              assert(
                pressRes.code === 0 && pressRes.json?.ok === true,
                `Calculator press(${fallbackBtn.label}) failed: ${pressRes.stdout}`
              );
              assert(pressRes.json.focusPreserved === true, "Calculator press stole focus");
              assert(pressRes.json.mousePreserved === true, "Calculator press moved mouse");
              pressSummary = `press(Calculator '${fallbackBtn.label}' OK)`;
            }
          }
        }

        return `set-value(verified=true, changed=[${setRes.json.changedFields.join(",")}]), scroll(${scrollRes.json.executedAction}), ${pressSummary}, focus/mouse preserved`;
      },
      {
        skipIf: !state.textEditPid || !state.textAreaIndex
          ? "Skipped: background TextEdit snapshot unavailable (TC-05 failed)"
          : null,
      }
    );

    // -----------------------------------------------------------------------
    // TC-07: Background / Occluded Window screenshot
    // -----------------------------------------------------------------------
    await runTestCase(
      "TC-07",
      "Background / Occluded Window Screenshot",
      async () => {
        const res = await runAxHelper([
          "screenshot",
          "--pid",
          String(state.textEditPid),
          "--window-index",
          String(state.textEditWindowIndex),
          "--max-width",
          "800",
          "--quality",
          "0.72",
          "--format",
          "jpeg",
          "--output",
          state.screenshotTmpFile,
        ]);

        assert(res.code === 0 && res.json?.ok === true, `screenshot failed: ${res.stdout || res.stderr}`);
        assert(res.json.mimeType === "image/jpeg", `Expected image/jpeg, got ${res.json.mimeType}`);
        assert(res.json.width > 0 && res.json.width <= 800, `Expected width <= 800, got ${res.json.width}`);
        assert(res.json.bytes > 1000, `Expected bytes > 1000, got ${res.json.bytes}`);
        assert(res.json.focusPreserved === true, "screenshot reported focusPreserved !== true");
        assert(res.json.mousePreserved === true, "screenshot reported mousePreserved !== true");
        if (state.textEditWindowId) {
          assert(
            res.json.windowId === state.textEditWindowId,
            `windowId mismatch: snapshot=${state.textEditWindowId} vs screenshot=${res.json.windowId}`
          );
        }

        assert(fs.existsSync(state.screenshotTmpFile), `Output file missing: ${state.screenshotTmpFile}`);
        const fileBuf = fs.readFileSync(state.screenshotTmpFile);
        assert(isValidJpegBuffer(fileBuf), "Captured file does not start with valid JPEG magic bytes (FF D8 FF)");
        assert(fileBuf.length === res.json.bytes, `File byte size (${fileBuf.length}) != JSON bytes (${res.json.bytes})`);

        return `${res.json.width}x${res.json.height} JPEG wid=${res.json.windowId} (${res.json.bytes} bytes, magic=FFD8FF, focus/mouse preserved)`;
      },
      {
        skipIf: !state.textEditPid
          ? "Skipped: background TextEdit window unavailable (TC-05 failed)"
          : null,
      }
    );

    // -----------------------------------------------------------------------
    // TC-08: MCP Server Stdio JSON-RPC End-to-End
    // -----------------------------------------------------------------------
    await runTestCase(
      "TC-08",
      "MCP Server Stdio JSON-RPC End-to-End",
      async () => {
        assert(fs.existsSync(MCP_SERVER_PATH), `MCP server script missing: ${MCP_SERVER_PATH}`);

        const client = new McpStdioClient(MCP_SERVER_PATH);
        let blockedClient = null;
        try {
          await client.initialize();

          // (a) tools/list must contain exact 5 tools
          const tools = await client.listTools();
          const toolNames = tools.map((t) => t.name).sort();
          const expectedTools = ["ax_action", "ax_list_apps", "ax_screenshot", "ax_snapshot", "ax_virtual_input"];
          assert(
            JSON.stringify(toolNames) === JSON.stringify(expectedTools),
            `Expected tools ${JSON.stringify(expectedTools)}, got ${JSON.stringify(toolNames)}`
          );

          // (b) tools/call ax_list_apps
          const listRes = await client.callTool("ax_list_apps", {});
          assert(!listRes.isError, `ax_list_apps returned error: ${listRes.text}`);
          assert(
            listRes.json?.ok === true && Array.isArray(listRes.json.apps),
            `ax_list_apps returned unexpected payload: ${listRes.text.slice(0, 200)}`
          );

          // (c) Read-before-act guard: ax_action before ax_snapshot MUST fail with SNAPSHOT_REQUIRED
          const guardRes = await client.callTool("ax_action", {
            pid: state.textEditPid,
            windowIndex: state.textEditWindowIndex,
            index: state.textAreaIndex,
            type: "set-value",
            value: "should-be-rejected",
          });
          assert(guardRes.isError === true, "Read-before-act guard did not set isError=true");
          const guardCode = guardRes.json?.errorCode ?? "";
          assert(
            guardCode === "SNAPSHOT_REQUIRED" || guardRes.text.includes("SNAPSHOT_REQUIRED"),
            `Expected SNAPSHOT_REQUIRED from read-before-act guard, got: ${guardRes.text}`
          );

          // (d) ax_snapshot on TextEdit
          const snapRes = await client.callTool("ax_snapshot", {
            pid: state.textEditPid,
            windowIndex: state.textEditWindowIndex,
          });
          assert(!snapRes.isError, `MCP ax_snapshot failed: ${snapRes.text}`);
          assert(snapRes.json?.ok === true, `MCP ax_snapshot ok !== true: ${snapRes.text.slice(0, 200)}`);
          const mcpTextArea = snapRes.json.elements?.find(
            (e) => e.role === "AXTextArea" && e.settableValue === true
          );
          assert(mcpTextArea, "MCP ax_snapshot did not find settable AXTextArea");

          // (e) ax_action set-value via MCP
          const mcpValue = `MCP E2E Verified ${ts}`;
          const actRes = await client.callTool("ax_action", {
            pid: state.textEditPid,
            windowIndex: state.textEditWindowIndex,
            index: mcpTextArea.index,
            type: "set-value",
            value: mcpValue,
            verifyDelayMs: 150,
          });
          assert(!actRes.isError, `MCP ax_action failed: ${actRes.text}`);
          assert(actRes.json?.ok === true, `MCP ax_action ok !== true: ${actRes.text}`);
          assert(actRes.json?.verified === true, `MCP ax_action verified !== true: ${actRes.text}`);
          assert(actRes.json?.focusPreserved === true, "MCP ax_action stole focus");
          assert(actRes.json?.mousePreserved === true, "MCP ax_action moved mouse");

          // (f0) Screenshot-before-act guard: coordinate ax_virtual_input before ax_screenshot MUST fail with SCREENSHOT_REQUIRED
          const shotGuardRes = await client.callTool("ax_virtual_input", {
            pid: state.textEditPid,
            windowId: state.textEditWindowId,
            type: "hover",
            x: 100,
            y: 100,
            coordinateSpace: "screenshot",
          });
          assert(shotGuardRes.isError === true, "Screenshot-before-act guard did not set isError=true");
          assert(
            shotGuardRes.json?.errorCode === "SCREENSHOT_REQUIRED" || shotGuardRes.text.includes("SCREENSHOT_REQUIRED"),
            `Expected SCREENSHOT_REQUIRED from virtual input guard, got: ${shotGuardRes.text}`
          );

          // (f) ax_screenshot via MCP returns BOTH text metadata and image block with valid JPEG
          const shotRes = await client.callTool("ax_screenshot", {
            pid: state.textEditPid,
            windowId: state.textEditWindowId,
            maxWidth: 800,
            quality: 0.72,
            format: "jpeg",
          });
          assert(!shotRes.isError, `MCP ax_screenshot failed: ${shotRes.text}`);
          assert(shotRes.text.length > 0, "MCP ax_screenshot missing text metadata block");
          assert(shotRes.image && shotRes.image.type === "image", "MCP ax_screenshot missing image block");
          assert(
            shotRes.image.mimeType === "image/jpeg",
            `MCP ax_screenshot expected image/jpeg, got ${shotRes.image.mimeType}`
          );
          const imgBuf = Buffer.from(shotRes.image.data ?? "", "base64");
          assert(imgBuf.length > 1000, `MCP ax_screenshot decoded image too small (${imgBuf.length} bytes)`);
          assert(isValidJpegBuffer(imgBuf), "MCP ax_screenshot image block is not valid JPEG (FF D8 FF)");

          // (f2) ax_virtual_input after ax_screenshot succeeds via MCP with zero focus/mouse drift
          const viRes = await client.callTool("ax_virtual_input", {
            pid: state.textEditPid,
            windowId: state.textEditWindowId,
            type: "hover",
            x: 160,
            y: 120,
            coordinateSpace: "screenshot",
            showCursor: false,
            verifyDelayMs: 50,
          });
          assert(!viRes.isError && viRes.json?.ok === true, `MCP ax_virtual_input failed: ${viRes.text}`);
          assert(viRes.json?.focusPreserved === true, "MCP ax_virtual_input stole focus");
          assert(viRes.json?.mousePreserved === true, "MCP ax_virtual_input moved mouse");

          // (f3) Cross-window guard: uncaptured windowId MUST NOT inherit another window's screenshot
          const crossWinGuard = await client.callTool("ax_virtual_input", {
            pid: state.textEditPid,
            windowId: 999999999,
            type: "hover",
            x: 20,
            y: 20,
            coordinateSpace: "screenshot",
          });
          assert(crossWinGuard.isError === true, "Cross-window screenshot guard did not set isError=true");
          assert(
            crossWinGuard.json?.errorCode === "SCREENSHOT_REQUIRED",
            `Expected SCREENSHOT_REQUIRED for uncaptured windowId, got: ${crossWinGuard.text}`
          );

          // (g) Blacklist test via MCP (live blocked app if available, plus deterministic Finder override)
          const liveBlocked = state.apps.find((a) => a.blocked);
          if (liveBlocked) {
            const liveBlockRes = await client.callTool("ax_snapshot", { pid: liveBlocked.pid });
            assert(liveBlockRes.isError === true, `Expected isError=true for blocked app ${liveBlocked.name}`);
            assert(
              liveBlockRes.json?.errorCode === "APP_BLOCKED" || liveBlockRes.text.includes("APP_BLOCKED"),
              `Expected APP_BLOCKED for ${liveBlocked.name}, got: ${liveBlockRes.text}`
            );
            const liveViBlock = await client.callTool("ax_virtual_input", {
              pid: liveBlocked.pid,
              type: "press_key",
              key: "escape",
            });
            assert(liveViBlock.isError === true, `Expected isError=true for blocked virtual_input on ${liveBlocked.name}`);
            assert(
              liveViBlock.json?.errorCode === "APP_BLOCKED" || liveViBlock.text.includes("APP_BLOCKED"),
              `Expected APP_BLOCKED for virtual_input on ${liveBlocked.name}, got: ${liveViBlock.text}`
            );
          } else {
            const finder = state.apps.find((a) => a.bundleId.toLowerCase() === "com.apple.finder");
            assert(finder, "No blocked app or Finder available for MCP blacklist test");
            blockedClient = new McpStdioClient(MCP_SERVER_PATH, {
              PASEO_AX_EXTRA_BLOCKED_BUNDLES: finder.bundleId,
            });
            await blockedClient.initialize();
            const blkRes = await blockedClient.callTool("ax_snapshot", { pid: finder.pid });
            assert(blkRes.isError === true, "Expected isError=true on blocked MCP snapshot");
            assert(
              blkRes.json?.errorCode === "APP_BLOCKED" || blkRes.text.includes("APP_BLOCKED"),
              `Expected APP_BLOCKED from MCP server, got: ${blkRes.text}`
            );
            const blkViRes = await blockedClient.callTool("ax_virtual_input", {
              pid: finder.pid,
              type: "press_key",
              key: "escape",
            });
            assert(blkViRes.isError === true, "Expected isError=true on blocked MCP virtual_input");
            assert(
              blkViRes.json?.errorCode === "APP_BLOCKED" || blkViRes.text.includes("APP_BLOCKED"),
              `Expected APP_BLOCKED from MCP virtual_input, got: ${blkViRes.text}`
            );
          }

          return `5 tools verified, SNAPSHOT_REQUIRED & SCREENSHOT_REQUIRED guards OK, snapshot+action+screenshot(${imgBuf.length}B)+virtual_input+APP_BLOCKED OK`;
        } finally {
          await client.close();
          if (blockedClient) await blockedClient.close();
        }
      },
      {
        skipIf: !state.textEditPid || !state.textAreaIndex
          ? "Skipped: background TextEdit window unavailable (TC-05 failed)"
          : null,
      }
    );

    // -----------------------------------------------------------------------
    // TC-09: Paseo Plugin Health Check
    // -----------------------------------------------------------------------
    await runTestCase("TC-09", "Paseo Plugin Health Check", async () => {
      const tcRes = await execFileAsync("npm", ["run", "typecheck"]);
      assert(tcRes.code === 0, `npm run typecheck failed:\n${tcRes.stdout}\n${tcRes.stderr}`);

      if (CLI.skipPluginCheck) {
        return "npm run typecheck passed (paseo plugin ls skipped via --skip-plugin-check)";
      }

      const paseoArgs = ["plugin", "ls", "--json"];
      if (CLI.host) {
        paseoArgs.push("--host", CLI.host);
      }
      const lsRes = await execFileAsync("paseo", paseoArgs);
      assert(lsRes.code === 0, `paseo plugin ls failed: ${lsRes.stderr || lsRes.stdout}`);

      const rawList = parseJsonOutput(lsRes.stdout);
      const list = Array.isArray(rawList) ? rawList : (Array.isArray(rawList?.plugins) ? rawList.plugins : null);
      assert(Array.isArray(list), `Unexpected paseo plugin ls JSON: ${lsRes.stdout.slice(0, 200)}`);

      const entry = list.find((p) => p && p.id === PLUGIN_ID);
      assert(
        entry,
        `Plugin '${PLUGIN_ID}' is not registered in Paseo. Run ./scripts/install.sh to install.`
      );
      assert(
        entry.status === "running",
        `Plugin '${PLUGIN_ID}' status is '${entry.status}' (expected 'running'). Error: ${entry.error ?? "none"}`
      );
      assert(!entry.error, `Plugin '${PLUGIN_ID}' reported error: ${entry.error}`);

      return `typecheck OK, Paseo plugin '${PLUGIN_ID}' status=running (no errors)`;
    });

    // -----------------------------------------------------------------------
    // TC-10: Virtual Input (Background Click, Keyboard, WindowId, Overlay & Blacklist)
    // -----------------------------------------------------------------------
    await runTestCase(
      "TC-10",
      "Virtual Input (Pointer, Key, Overlay, Guard)",
      async () => {
        // 10a. Background click via screenshot coordinate space + windowId + click-through overlay
        const clickRes = await runAxHelper([
          "virtual-input",
          "--pid",
          String(state.textEditPid),
          "--window-id",
          String(state.textEditWindowId),
          "--type",
          "click",
          "--x",
          "220",
          "--y",
          "180",
          "--coordinate-space",
          "screenshot",
          "--show-cursor",
          "--verify-delay-ms",
          "100",
        ]);
        assert(clickRes.code === 0 && clickRes.json?.ok === true, `virtual-input click failed: ${clickRes.stdout || clickRes.stderr}`);
        assert(clickRes.json.windowId === state.textEditWindowId, `windowId mismatch: ${clickRes.json.windowId}`);
        assert(clickRes.json.focusPreserved === true, "virtual-input click stole foreground focus");
        assert(clickRes.json.mousePreserved === true, "virtual-input click moved physical mouse");

        // 10b. Background type_text (including CRLF + Emoji straddling 16-unit UTF-16 chunk boundary) & press_key
        const typeRes = await runAxHelper([
          "virtual-input",
          "--pid",
          String(state.textEditPid),
          "--window-id",
          String(state.textEditWindowId),
          "--type",
          "type_text",
          "--text",
          "0123456789abcde🚀\r\n[VirtualInputOK]",
          "--verify-delay-ms",
          "80",
        ]);
        assert(typeRes.code === 0 && typeRes.json?.ok === true, `virtual-input type_text failed: ${typeRes.stdout || typeRes.stderr}`);
        assert(typeRes.json.focusPreserved === true, "virtual-input type_text stole focus");
        assert(typeRes.json.mousePreserved === true, "virtual-input type_text moved mouse");

        const keyRes = await runAxHelper([
          "virtual-input",
          "--pid",
          String(state.textEditPid),
          "--window-id",
          String(state.textEditWindowId),
          "--type",
          "press_key",
          "--key",
          "escape",
          "--verify-delay-ms",
          "50",
        ]);
        assert(keyRes.code === 0 && keyRes.json?.ok === true, `virtual-input press_key failed: ${keyRes.stdout || keyRes.stderr}`);
        assert(keyRes.json.focusPreserved === true, "virtual-input press_key stole focus");
        assert(keyRes.json.mousePreserved === true, "virtual-input press_key moved mouse");

        // 10b2. Verify '+' / 'plus' key parsing does not fail with INVALID_ARGUMENTS
        const plusKeyRes = await runAxHelper([
          "virtual-input",
          "--pid",
          String(state.textEditPid),
          "--window-id",
          String(state.textEditWindowId),
          "--type",
          "press_key",
          "--key",
          "shift+plus",
          "--verify-delay-ms",
          "30",
        ]);
        assert(plusKeyRes.code === 0 && plusKeyRes.json?.ok === true, `virtual-input press_key shift+plus failed: ${plusKeyRes.stdout || plusKeyRes.stderr}`);
        assert(plusKeyRes.json.focusPreserved === true, "virtual-input shift+plus stole focus");
        assert(plusKeyRes.json.mousePreserved === true, "virtual-input shift+plus moved mouse");

        // 10c. On-screen --show-cursor overlay regression check (ensures zero SIGSEGV double-free)
        let visibleApp =
          state.apps.find((a) => !a.blocked && a.isActive && a.windowCount > 0) ??
          state.apps.find((a) => !a.blocked && !a.isHidden && a.windowCount > 0) ??
          state.apps.find((a) => !a.blocked && a.windowCount > 0);
        let overlayVerified = false;
        if (visibleApp) {
          const visHover = await runAxHelper([
            "virtual-input",
            "--pid",
            String(visibleApp.pid),
            "--type",
            "hover",
            "--x",
            "12",
            "--y",
            "12",
            "--coordinate-space",
            "window",
            "--show-cursor",
            "--verify-delay-ms",
            "30",
          ]);
          assert(
            visHover.code === 0 && visHover.json?.ok === true,
            `On-screen --show-cursor overlay failed (code=${visHover.code}): ${visHover.stdout || visHover.stderr}`
          );
          assert(visHover.json.focusPreserved === true, "On-screen overlay hover stole focus");
          assert(visHover.json.mousePreserved === true, "On-screen overlay hover moved physical mouse");
          assert(
            visHover.json.verified === false,
            `Expected verified=false when hover caused no title/image change, got ${visHover.json.verified}`
          );
          overlayVerified = visHover.json.cursorShown === true;
        }

        // 10d. Hard blacklist enforcement on virtual-input
        const finder =
          state.apps.find((a) => a.bundleId.toLowerCase() === "com.apple.finder") ??
          state.apps.find((a) => !a.blocked && a.bundleId);
        assert(finder, "No running app available for virtual-input blacklist test");
        const blkVi = await runAxHelper(
          ["virtual-input", "--pid", String(finder.pid), "--type", "click", "--x", "50", "--y", "50"],
          { env: { PASEO_AX_EXTRA_BLOCKED_BUNDLES: finder.bundleId } }
        );
        assert(
          blkVi.json?.ok === false && blkVi.json?.errorCode === "APP_BLOCKED",
          `Expected APP_BLOCKED on virtual-input, got: ${blkVi.stdout}`
        );

        return `wid=${state.textEditWindowId} click(coordSpace=screenshot)+type_text+press_key+overlay(shown=${overlayVerified},noSIGSEGV)+verifiedGuard+APP_BLOCKED OK, focus/mouse preserved`;
      },
      {
        skipIf: !state.textEditPid || !state.textEditWindowId
          ? "Skipped: background TextEdit windowId unavailable (TC-05 failed)"
          : null,
      }
    );
  } finally {
    // -----------------------------------------------------------------------
    // Guaranteed Clean Teardown (zero stray test windows or temp files)
    // -----------------------------------------------------------------------
    if (state.textEditTmpBase) {
      try {
        const escapedName = state.textEditTmpBase.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
        // Close ONLY our disposable test document without activating TextEdit
        await execFileAsync("osascript", [
          "-e",
          `tell application "TextEdit"
            if it is running then
              try
                close (every document whose name is "${escapedName}") saving no
              end try
            end if
          end tell`,
        ]);
        if (!state.textEditWasRunning) {
          await execFileAsync("osascript", [
            "-e",
            `tell application "TextEdit"
              if it is running and (count of documents) is 0 then
                quit saving no
              end if
            end tell`,
          ]);
        }
      } catch {
        // ignore cleanup errors
      }
    }

    if (!state.calcWasRunning && state.calcPid) {
      try {
        process.kill(state.calcPid, "SIGTERM");
      } catch {
        // ignore
      }
    }

    for (const tmpPath of [state.textEditTmpFile, state.screenshotTmpFile]) {
      if (tmpPath && fs.existsSync(tmpPath)) {
        try {
          fs.unlinkSync(tmpPath);
        } catch {
          // ignore
        }
      }
    }
  }

  // -------------------------------------------------------------------------
  // Print Crisp Summary Table & Optional JSON Report
  // -------------------------------------------------------------------------
  const passed = results.filter((r) => r.status === "PASS").length;
  const failed = results.filter((r) => r.status === "FAIL").length;
  const skipped = results.filter((r) => r.status === "SKIP").length;
  const totalMs = results.reduce((acc, r) => acc + r.durationMs, 0);

  console.log("\n=== Paseo AX Computer Use — Self-Test Summary ===");
  console.log("ID     | Status | Time    | Test Case                                     | Detail");
  console.log("-------+--------+---------+-----------------------------------------------+----------------------------------------");
  for (const r of results) {
    const idCol = r.id.padEnd(6);
    const stCol = r.status.padEnd(6);
    const msCol = `${r.durationMs}ms`.padStart(7);
    const nameCol = r.name.slice(0, 45).padEnd(45);
    console.log(`${idCol} | ${stCol} | ${msCol} | ${nameCol} | ${r.detail}`);
  }
  console.log("-------+--------+---------+-----------------------------------------------+----------------------------------------");
  console.log(`Total: ${results.length} | PASS: ${passed} | FAIL: ${failed} | SKIP: ${skipped} | Duration: ${totalMs}ms\n`);

  if (CLI.jsonPath) {
    const report = {
      timestamp: new Date().toISOString(),
      pluginId: PLUGIN_ID,
      pluginDir: PLUGIN_DIR,
      summary: { total: results.length, passed, failed, skipped, durationMs: totalMs },
      results,
    };
    fs.mkdirSync(path.dirname(path.resolve(CLI.jsonPath)), { recursive: true });
    fs.writeFileSync(CLI.jsonPath, JSON.stringify(report, null, 2) + "\n", "utf8");
    console.log(`JSON report written to: ${CLI.jsonPath}`);
  }

  process.exit(failed === 0 && skipped === 0 ? 0 : 1);
}

main().catch((err) => {
  console.error("[self-test] Fatal unhandled error:", err);
  process.exit(1);
});
