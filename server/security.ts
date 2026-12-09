import { parseCsvList } from "../shared/settings";

export const DEFAULT_BLOCKED_BUNDLE_IDS: readonly string[] = [
  // Terminals & Shells
  "com.apple.terminal",
  "com.googlecode.iterm2",
  "dev.warp.warp-stable",
  "dev.warp.warp-preview",
  "net.kovidgoyal.kitty",
  "org.alacritty",
  "io.alacritty",
  "com.mitchellh.ghostty",
  "com.github.wez.wezterm",
  "co.zeit.hyper",
  "com.panic.prompt",
  "com.termius-dmg.mac",
  "com.tabby.tabby",
  // Password Managers & Keychains
  "com.1password.1password",
  "com.agilebits.onepassword7",
  "com.agilebits.onepassword-osx",
  "com.bitwarden.desktop",
  "com.apple.keychainaccess",
  "com.apple.passwords",
  "org.keepassxc.keepassxc",
  "com.dashlane.dashlane",
  "com.lastpass.lastpass",
  "com.enpass.enpass",
  "com.nordpass.macos",
  "com.roboform.mac",
  "com.keepersecurity.passwordmanager",
  // System Auth / Security Agents
  "com.apple.securityagent",
  "com.apple.localauthentication.uiagent",
  "com.apple.coreauthui",
];

export const DEFAULT_BLOCKED_NAME_KEYWORDS: readonly string[] = [
  "1password",
  "bitwarden",
  "keepass",
  "keychain access",
  "钥匙串访问",
  "passwords",
  "密码",
  "lastpass",
  "dashlane",
  "nordpass",
  "enpass",
  "terminal",
  "终端",
  "iterm",
  "ghostty",
  "alacritty",
  "kitty",
  "wezterm",
  "warp",
  "securityagent",
];

const defaultBundleSet = new Set(DEFAULT_BLOCKED_BUNDLE_IDS);

export interface ExtraBlockPolicy {
  bundleIds?: readonly string[];
  nameKeywords?: readonly string[];
}

export function normalizeCsvEnv(raw: string): string {
  return parseCsvList(raw).join(",");
}

export function getBlockedReason(
  app: { name?: string | null; bundleId?: string | null },
  extra?: ExtraBlockPolicy,
): string | null {
  const bundleId = (app.bundleId ?? "").trim();
  const name = (app.name ?? "").trim();
  const lowerBundle = bundleId.toLowerCase();
  const lowerName = name.toLowerCase();

  if (lowerBundle && defaultBundleSet.has(lowerBundle)) {
    return `Sensitive app blocked by default security policy (bundleId: ${bundleId})`;
  }

  const extraBundles = new Set(
    (extra?.bundleIds ?? []).map((item) => item.trim().toLowerCase()).filter(Boolean),
  );
  if (lowerBundle && extraBundles.has(lowerBundle)) {
    return `App blocked by user policy (bundleId: ${bundleId})`;
  }

  for (const kw of DEFAULT_BLOCKED_NAME_KEYWORDS) {
    if (lowerName === kw || lowerName.includes(kw)) {
      return `Sensitive app blocked by default security policy (matched keyword: ${kw})`;
    }
  }

  for (const rawKw of extra?.nameKeywords ?? []) {
    const kw = rawKw.trim().toLowerCase();
    if (!kw) continue;
    if (lowerName === kw || lowerName.includes(kw)) {
      return `App blocked by user policy (matched keyword: ${kw})`;
    }
  }

  return null;
}
