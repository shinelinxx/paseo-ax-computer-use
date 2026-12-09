import type { PluginClientContext } from "@getpaseo/plugin/client";
import { axPluginText } from "./client/i18n";
import { AxSettingsScreen } from "./client/settings";

export default function contribute(client: PluginClientContext) {
  const fallbackLocale = client.i18n?.locale;

  const removeSettings = client.addSettingsScreen({
    id: "general",
    title: axPluginText("nav.settingsTitle", fallbackLocale),
    icon: "Monitor",
    Component: AxSettingsScreen,
  });

  const removeCommand = client.addCommandCenterItem({
    id: "open-ax-settings",
    title: axPluginText("nav.commandTitle", fallbackLocale),
    icon: "Monitor",
    context: "global",
    keywords: [
      "ax",
      "computer",
      "use",
      "accessibility",
      "macos",
      "mcp",
      "settings",
      "diagnostics",
      "无障碍",
      "后台操控",
      "虚拟鼠标",
      "设置",
    ],
    onSelect({ openSettings }) {
      openSettings("general");
    },
  });

  return () => {
    removeCommand();
    removeSettings();
  };
}
