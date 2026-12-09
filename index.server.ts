import fs from "node:fs";
import type { PluginServerContext } from "@getpaseo/plugin/server";
import { runDiagnosticsCheck, runRebuildBinary } from "./server/diagnostics";
import { resolveAxHelperBinary, resolveMcpServerPath, resolvePluginRoot } from "./server/paths";
import { normalizeCsvEnv } from "./server/security";
import { diagnosticsCheckRpc, rebuildBinaryRpc } from "./shared/rpc";
import { axSettings } from "./shared/settings";

const AX_PROMPT_MARKER = "[AX Computer Use]";
const AX_SKILL_PROMPT = [
  `${AX_PROMPT_MARKER} Background macOS Accessibility & Window Capture MCP rules:`,
  "1. Read-before-act: call ax_list_apps -> ax_snapshot(pid) -> ax_action(pid, index, ...). Never guess element indices.",
  "2. Semantic-first, visual fallback: prefer ax_snapshot for UI structure, controls, and text; use ax_screenshot(pid) only when the AX tree is sparse, canvas-rendered, or needs visual confirmation.",
  "3. Closed-loop verification: inspect ax_action's verified, changedFields, before/after state, focusPreserved, and mousePreserved; re-run ax_snapshot if the UI changed.",
  "4. Strict security blacklist: never attempt to control terminals, password managers, Keychain/Passwords, system auth dialogs, or user-blocked apps. If Accessibility or Screen Recording permission is denied, instruct the user clearly to grant it in macOS System Settings -> Privacy & Security.",
].join("\n");

interface OpenRequestCapabilities {
  mcpServers?: boolean;
  appendSystemPrompt?: boolean;
}

export default function contribute(server: PluginServerContext) {
  const settings = server.registerSettings(axSettings);

  server.handle(diagnosticsCheckRpc, async () => {
    const state = await settings.read();
    return runDiagnosticsCheck(state.status === "ready" ? state.values : undefined);
  });

  server.handle(rebuildBinaryRpc, async () => {
    return runRebuildBinary();
  });

  const removeHook = server.addHook("agent.open.before", async ({ request }) => {
    if (request.purpose === "history" || request.background) {
      return;
    }

    const state = await settings.read();
    if (state.status !== "ready") {
      return;
    }

    const values = state.values;
    if (!values.enabled || !values.injectIntoAllAgents) {
      return;
    }

    const capabilities = (request as { capabilities?: OpenRequestCapabilities }).capabilities;
    const supportsMcp = capabilities?.mcpServers !== false;
    const supportsPrompt = capabilities?.appendSystemPrompt !== false;

    const pluginRoot = resolvePluginRoot();
    const mcpServerPath = resolveMcpServerPath(pluginRoot);
    const mcpServerAvailable = supportsMcp && fs.existsSync(mcpServerPath);

    let nextMcpServers = request.mcpServers;
    let changed = false;

    if (mcpServerAvailable) {
      const resolvedBinary = resolveAxHelperBinary(pluginRoot);
      const env: Record<string, string> = {
        PASEO_AX_HELPER_BIN: resolvedBinary.path,
        PASEO_AX_EXTRA_BLOCKED_BUNDLES: normalizeCsvEnv(values.extraBlockedBundleIds),
        PASEO_AX_EXTRA_BLOCKED_NAMES: normalizeCsvEnv(values.extraBlockedNames),
        PASEO_AX_REQUIRE_SNAPSHOT: String(values.requireSnapshotBeforeAction),
        PASEO_AX_MAX_WIDTH: String(values.defaultMaxWidth),
        PASEO_AX_JPEG_QUALITY: String(values.defaultJpegQuality),
        PASEO_AX_VERIFY_DELAY_MS: String(values.defaultVerifyDelayMs),
      };

      nextMcpServers = {
        ...request.mcpServers,
        "ax-computer-use": {
          type: "stdio",
          command: process.execPath,
          args: [mcpServerPath],
          env,
        },
      };
      changed = true;
    }

    let nextAppendSystemPrompt = request.appendSystemPrompt;
    if (values.appendSkillPrompt && supportsPrompt) {
      const existing = request.appendSystemPrompt ?? [];
      const alreadyInjected = existing.some((entry) => entry.includes(AX_PROMPT_MARKER));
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
      mcpServers: nextMcpServers,
      ...(nextAppendSystemPrompt ? { appendSystemPrompt: nextAppendSystemPrompt } : {}),
    };
  });

  return () => {
    if (typeof removeHook === "function") {
      removeHook();
    }
  };
}
