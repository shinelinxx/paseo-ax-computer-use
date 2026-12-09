import type { PluginServerContext } from "@getpaseo/plugin/server";
import { createAxAgentTools } from "./server/agent-tools";
import { runDiagnosticsCheck, runRebuildBinary } from "./server/diagnostics";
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

    const existingTools = Array.isArray(request.tools) ? request.tools : [];
    const existingNames = new Set(existingTools.map((tool) => tool.name));
    const toolsToAdd = createAxAgentTools(values).filter((tool) => !existingNames.has(tool.name));
    const nextTools = toolsToAdd.length > 0 ? [...existingTools, ...toolsToAdd] : existingTools;
    let changed = toolsToAdd.length > 0;

    let nextAppendSystemPrompt = request.appendSystemPrompt;
    if (values.appendSkillPrompt) {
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
      tools: nextTools,
      ...(nextAppendSystemPrompt ? { appendSystemPrompt: nextAppendSystemPrompt } : {}),
    };
  });

  return () => {
    if (typeof removeHook === "function") {
      removeHook();
    }
  };
}
