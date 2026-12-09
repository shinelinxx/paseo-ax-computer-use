import type { PluginServerContext } from "@getpaseo/plugin/server";
import {
  clearAgentSnapshots,
  clearAllSnapshots,
  createAxAgentTools,
} from "./server/agent-tools";
import { runDiagnosticsCheck, runRebuildBinary } from "./server/diagnostics";
import { diagnosticsCheckRpc, rebuildBinaryRpc } from "./shared/rpc";
import { axSettings, axSettingsSchema, type AxSettings } from "./shared/settings";

const AX_PROMPT_MARKER = "[AX Computer Use]";
const AX_TOOL_NAMES = new Set(["ax_list_apps", "ax_snapshot", "ax_action", "ax_screenshot"]);
const AX_SKILL_PROMPT = [
  `${AX_PROMPT_MARKER} Background macOS Accessibility & Window Capture MCP rules:`,
  "1. Read-before-act: call ax_list_apps -> ax_snapshot(pid) -> ax_action(pid, index, ...). Never guess element indices.",
  "2. Semantic-first, visual fallback: prefer ax_snapshot for UI structure, controls, and text; use ax_screenshot(pid) only when the AX tree is sparse, canvas-rendered, or needs visual confirmation.",
  "3. Closed-loop verification: inspect ax_action's verified, changedFields, before/after state, focusPreserved, and mousePreserved; re-run ax_snapshot if the UI changed.",
  "4. Strict security blacklist: never attempt to control terminals, password managers, Keychain/Passwords, system auth dialogs, or user-blocked apps. If Accessibility or Screen Recording permission is denied, instruct the user clearly to grant it in macOS System Settings -> Privacy & Security.",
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
          }
        })
      : null;

  async function readLiveSettings(): Promise<AxSettings | null> {
    if (cachedSettings) {
      return cachedSettings;
    }
    const state = await settings.read();
    if (state.status === "ready") {
      cachedSettings = state.values;
      return state.values;
    }
    return null;
  }

  const getCurrentSettings = (): AxSettings => cachedSettings ?? fallbackDefaults;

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

  const removeOpenHook = server.addHook("agent.open.before", async ({ request }) => {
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

    const existingTools = Array.isArray(request.tools) ? request.tools : [];
    const existingNames = new Set(existingTools.map((tool) => tool.name));
    const hasAllTools = Array.from(AX_TOOL_NAMES).every((name) => existingNames.has(name));
    const toolsToAdd = hasAllTools
      ? []
      : createAxAgentTools(getCurrentSettings).filter((tool) => !existingNames.has(tool.name));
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

  const removeCloseHook = server.addHook("agent.close.after", async ({ agent }) => {
    clearAgentSnapshots(agent.id);
  });

  const removeArchiveHook = server.addHook("agent.archive.after", async ({ agent }) => {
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
