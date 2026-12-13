import fs from "node:fs";
import type { PluginServerContext, PluginSessionOpenRequest } from "@getpaseo/plugin/server";
import {
  clearAgentSnapshots,
  clearAllSnapshots,
  createAxAgentTools,
} from "./server/agent-tools";
import { runDiagnosticsCheck, runRebuildBinary } from "./server/diagnostics";
import {
  getCachedAxHelperBinary,
  getCachedPluginRoot,
  resolveMcpServerPath,
  resolveNodeCommand,
} from "./server/paths";
import { mergeExtraBlockedEnv } from "./server/security";
import { diagnosticsCheckRpc, rebuildBinaryRpc } from "./shared/rpc";
import { axSettings, axSettingsSchema, type AxSettings } from "./shared/settings";

const AX_PROMPT_MARKER = "[AX Computer Use]";
const AX_TOOL_NAMES = new Set([
  "ax_list_apps",
  "ax_snapshot",
  "ax_action",
  "ax_screenshot",
  "ax_virtual_input",
]);
/** Providers whose Paseo integration does not expose plugin `request.tools` and instead consumes `request.mcpServers`. */
const MCP_SERVER_FALLBACK_PROVIDERS = new Set(["opencode"]);
const AX_SKILL_PROMPT = [
  `${AX_PROMPT_MARKER} Background macOS Accessibility, Window Capture & Virtual Pointer MCP rules:`,
  "1. Semantic-first (native & Electron UI): call ax_list_apps -> ax_snapshot(pid) -> ax_action(pid, index, ...). Never guess element indices.",
  "2. Visual fallback (sparse/custom-drawn UI such as Qt, Canvas, trading charts): when ax_snapshot returns contentInteractiveCount < 3, call ax_screenshot(pid) and use ax_virtual_input(pid, windowId, type, x, y, coordinateSpace='screenshot') or press_key/type_text. NEVER fall back to shell swift -e, cliclick, osascript activate, or global .cghidEventTap events that hijack the physical mouse or foreground focus.",
  "3. Closed-loop verification: inspect verified, changedFields, focusPreserved, mousePreserved, and windowId; re-run ax_snapshot or ax_screenshot if UI changed.",
  "4. Strict security blacklist: never attempt to control terminals, password managers, Keychain/Passwords, system auth dialogs, AXSecureTextField, or user-blocked apps. If Accessibility or Screen Recording permission is denied, instruct the user clearly to grant it in macOS System Settings -> Privacy & Security.",
].join("\n");

export default function contribute(server: PluginServerContext) {
  const settings = server.registerSettings(axSettings);
  let cachedSettings: AxSettings | null = null;
  const fallbackDefaults: AxSettings = axSettingsSchema.parse({});

  // Warm settings cache and keep it live via subscription when available
  void settings.read().then((state) => {
    if (state.status === "ready") {
      cachedSettings = state.values;
    }
  }).catch(() => {
    // Ignore warm-up errors; hook will retry lazily.
  });

  const maybeSubscribable = settings as {
    subscribe?: (cb: (state: { status: string; values?: AxSettings }) => void) => () => void;
  };
  const unsubscribeSettings =
    typeof maybeSubscribable.subscribe === "function"
      ? maybeSubscribable.subscribe((state) => {
          if (state.status === "ready" && state.values) {
            cachedSettings = state.values;
          } else {
            cachedSettings = null;
          }
        })
      : null;

  async function readLiveSettings(): Promise<AxSettings | null> {
    if (cachedSettings && unsubscribeSettings !== null) {
      return cachedSettings;
    }
    const state = await settings.read();
    if (state.status === "ready") {
      cachedSettings = state.values;
      return state.values;
    }
    cachedSettings = null;
    return null;
  }

  const getCurrentSettings = async (): Promise<AxSettings> =>
    (await readLiveSettings()) ?? fallbackDefaults;

  server.handle(diagnosticsCheckRpc, async () => {
    const state = await settings.read();
    if (state.status === "ready") {
      cachedSettings = state.values;
    }
    return runDiagnosticsCheck(state.status === "ready" ? state.values : undefined);
  });

  server.handle(rebuildBinaryRpc, async () => {
    return runRebuildBinary();
  });

  const handleOpenBefore = async ({ request }: { request: PluginSessionOpenRequest }) => {
    if (process.platform !== "darwin") {
      return;
    }
    if (request.purpose === "history" || request.background) {
      return;
    }

    const values = await readLiveSettings();
    if (!values || !values.enabled || !values.injectIntoAllAgents) {
      return;
    }

    let nextTools = request.tools;
    let nextMcpServers = request.mcpServers;
    let changed = false;

    if (MCP_SERVER_FALLBACK_PROVIDERS.has(request.provider)) {
      const existingMcp = request.mcpServers ?? {};
      const alreadyHasMcp =
        Object.prototype.hasOwnProperty.call(existingMcp, "ax-computer-use")
        || Object.prototype.hasOwnProperty.call(existingMcp, "paseo-ax-computer-use");
      if (!alreadyHasMcp) {
        const pluginRoot = getCachedPluginRoot();
        const mcpServerPath = resolveMcpServerPath(pluginRoot);
        if (fs.existsSync(mcpServerPath)) {
          const binary = getCachedAxHelperBinary();
          const nodeCmd = resolveNodeCommand();
          const env: Record<string, string> = {
            ...(nodeCmd.extraEnv ?? {}),
            PASEO_AX_HELPER_BIN: binary.path,
            PASEO_AX_EXTRA_BLOCKED_BUNDLES: mergeExtraBlockedEnv(
              process.env.PASEO_AX_EXTRA_BLOCKED_BUNDLES,
              values.extraBlockedBundleIds,
            ),
            PASEO_AX_EXTRA_BLOCKED_NAMES: mergeExtraBlockedEnv(
              process.env.PASEO_AX_EXTRA_BLOCKED_NAMES,
              values.extraBlockedNames,
            ),
            PASEO_AX_REQUIRE_SNAPSHOT: String(values.requireSnapshotBeforeAction),
            PASEO_AX_REQUIRE_SCREENSHOT: String(values.requireScreenshotBeforeVirtualInput),
            PASEO_AX_SHOW_VIRTUAL_CURSOR: String(values.showVirtualCursor),
            PASEO_AX_MAX_WIDTH: String(values.defaultMaxWidth),
            PASEO_AX_JPEG_QUALITY: String(values.defaultJpegQuality),
            PASEO_AX_VERIFY_DELAY_MS: String(values.defaultVerifyDelayMs),
          };
          nextMcpServers = {
            ...existingMcp,
            "ax-computer-use": {
              type: "stdio",
              command: nodeCmd.command,
              args: [mcpServerPath],
              env,
            },
          };
          changed = true;
        }
      }
    } else {
      const existingTools = Array.isArray(request.tools) ? request.tools : [];
      const existingNames = new Set(existingTools.map((tool: { name: string }) => tool.name));
      const hasAllTools = Array.from(AX_TOOL_NAMES).every((name) => existingNames.has(name));
      const toolsToAdd = hasAllTools
        ? []
        : createAxAgentTools(getCurrentSettings).filter((tool) => !existingNames.has(tool.name));
      if (toolsToAdd.length > 0) {
        nextTools = [...existingTools, ...toolsToAdd];
        changed = true;
      }
    }

    let nextAppendSystemPrompt = request.appendSystemPrompt;
    if (values.appendSkillPrompt) {
      const existing = request.appendSystemPrompt ?? [];
      const alreadyInjected = existing.some((entry: string) => entry.includes(AX_PROMPT_MARKER));
      if (!alreadyInjected) {
        nextAppendSystemPrompt = [...existing, AX_SKILL_PROMPT];
        changed = true;
      }
    }

    if (!changed) {
      return;
    }

    return {
      ...request,
      tools: nextTools,
      mcpServers: nextMcpServers,
      ...(nextAppendSystemPrompt ? { appendSystemPrompt: nextAppendSystemPrompt } : {}),
    };
  };

  const hasAddHook = typeof (server as { addHook?: unknown }).addHook === "function";

  const removeOpenHook = hasAddHook
    ? server.addHook("agent.open.before", handleOpenBefore)
    : server.before("agent.session_open", handleOpenBefore);

  const removeCloseHook = hasAddHook
    ? server.addHook("agent.close.after", async ({ agent }) => {
        clearAgentSnapshots(agent.id);
      })
    : server.on("agent.closed", async ({ agent }) => {
        clearAgentSnapshots(agent.id);
      });

  const removeArchiveHook = hasAddHook
    ? server.addHook("agent.archive.after", async ({ agent }) => {
        clearAgentSnapshots(agent.id);
      })
    : server.on("agent.archived", async ({ agent }) => {
        clearAgentSnapshots(agent.id);
      });

  return () => {
    if (typeof removeOpenHook === "function") removeOpenHook();
    if (typeof removeCloseHook === "function") removeCloseHook();
    if (typeof removeArchiveHook === "function") removeArchiveHook();
    if (typeof unsubscribeSettings === "function") unsubscribeSettings();
    clearAllSnapshots();
  };
}
