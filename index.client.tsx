import type { PluginClientContext } from "@getpaseo/plugin/client";
import { AxSettingsScreen } from "./client/settings";

export default function contribute(client: PluginClientContext) {
  const removeSettings = client.addSettingsScreen({
    id: "general",
    title: "AX Computer Use",
    icon: "Monitor",
    Component: AxSettingsScreen,
  });

  const removeCommand = client.addCommandCenterItem({
    id: "open-ax-settings",
    title: "AX Computer Use: Settings & Diagnostics",
    icon: "Monitor",
    context: "global",
    keywords: ["ax", "computer", "use", "accessibility", "macos", "mcp", "settings", "diagnostics"],
    onSelect({ openSettings }) {
      openSettings("general");
    },
  });

  return () => {
    removeCommand();
    removeSettings();
  };
}
