import AppKit
import ApplicationServices
import CoreGraphics
import Foundation
import ImageIO
import ScreenCaptureKit
import UniformTypeIdentifiers

// MARK: - Built-in Security Policy (Defense-in-Depth)

private let defaultBlockedBundleIds: Set<String> = [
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
]

private let defaultBlockedNameKeywords: [String] = [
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
]

private let interactiveRoles: Set<String> = [
    "AXButton",
    "AXCheckBox",
    "AXRadioButton",
    "AXPopUpButton",
    "AXMenuButton",
    "AXComboBox",
    "AXTextField",
    "AXTextArea",
    "AXSearchField",
    "AXSecureTextField",
    "AXSlider",
    "AXIncrementor",
    "AXLink",
    "AXTab",
    "AXDisclosureTriangle",
    "AXSegmentedControl",
    "AXMenuItem",
    "AXMenuBarItem",
    "AXColorWell",
    "AXDateField",
    "AXSwitch",
    "AXCell",
    "AXRow",
    "AXOutlineRow",
    "AXScrollArea",
]

private let actionableNames: Set<String> = [
    "AXPress",
    "AXConfirm",
    "AXPick",
    "AXShowMenu",
    "AXIncrement",
    "AXDecrement",
    "AXCancel",
    "AXOpen",
    "AXShowAlternateUI",
]

private let coreInputAndScrollRoles: Set<String> = [
    "AXTextArea",
    "AXTextField",
    "AXSearchField",
    "AXComboBox",
    "AXSecureTextField",
    "AXScrollArea",
]

private let knownBooleanFlags: Set<String> = [
    "include-accessory",
    "include-all",
    "include-menubar",
    "no-enhanced-ui",
    "no-base64",
]

private let knownValueOptions: Set<String> = [
    "pid",
    "index",
    "type",
    "value",
    "delta-x",
    "delta-y",
    "window-index",
    "max-depth",
    "max-nodes",
    "verify-delay-ms",
    "max-width",
    "quality",
    "format",
    "output",
]

private let electronOrBrowserBundlePrefixes: [String] = [
    "com.google.chrome",
    "org.chromium.",
    "com.brave.browser",
    "com.microsoft.edgemac",
    "company.thebrowser.",
    "com.electron.",
    "com.tinyspeck.slackmacgap",
    "com.hnc.discord",
    "com.microsoft.vscode",
    "com.todesktop.",
    "notion.id",
    "md.obsidian",
    "com.figma.desktop",
]

// MARK: - JSON Models

struct RectJSON: Codable {
    let x: Double
    let y: Double
    let width: Double
    let height: Double
}

struct PointJSON: Codable {
    let x: Double
    let y: Double
}

struct PermissionsJSON: Codable {
    let accessibility: Bool
    let screenRecording: Bool
}

struct AppInfoJSON: Codable {
    let name: String
    let bundleId: String
    let pid: Int32
    let isActive: Bool
    let isHidden: Bool
    let windowCount: Int
    let blocked: Bool
    let blockedReason: String?
}

struct WindowSummaryJSON: Codable {
    let index: Int
    let title: String
    let subrole: String
    let minimized: Bool
    let frame: RectJSON?
}

struct ElementJSON: Codable {
    let index: Int
    let path: [Int]
    let role: String
    let subrole: String?
    let roleDescription: String?
    let title: String?
    let description: String?
    let label: String
    let value: String?
    let placeholder: String?
    let identifier: String?
    let help: String?
    let enabled: Bool
    let focused: Bool
    let selected: Bool?
    let settableValue: Bool
    let actions: [String]
    let frame: RectJSON?
    let depth: Int
}

struct SnapshotCacheFile: Codable {
    let snapshotId: String
    let timestampMs: Int64
    let pid: Int32
    let bundleId: String
    let appName: String
    let windowIndex: Int
    let maxDepth: Int
    let maxNodes: Int
    let includeAll: Bool
    let includeMenuBar: Bool?
    let elements: [ElementJSON]
}

struct ScrollPositionJSON: Codable, Equatable {
    let vertical: Double?
    let horizontal: Double?
}

struct ElementStateJSON: Codable {
    let role: String
    let title: String?
    let description: String?
    let value: String?
    let enabled: Bool
    let focused: Bool
    let selected: Bool?
    let frame: RectJSON?
    let actions: [String]
}

struct ErrorResponse: Codable {
    let ok: Bool
    let command: String
    let errorCode: String
    let message: String
    let permissionHint: String?
    let details: [String: String]?
}

struct CheckPermissionsResponse: Codable {
    let ok: Bool
    let command: String
    let permissions: PermissionsJSON
    let osVersion: String
    let frontmostApp: String?
    let frontmostPid: Int32?
    let hint: String?
}

struct ListAppsResponse: Codable {
    let ok: Bool
    let command: String
    let permissions: PermissionsJSON
    let frontmostPid: Int32?
    let count: Int
    let apps: [AppInfoJSON]
}

struct SnapshotResponse: Codable {
    let ok: Bool
    let command: String
    let snapshotId: String
    let pid: Int32
    let appName: String
    let bundleId: String
    let isActive: Bool
    let hasWindow: Bool
    let windowIndex: Int
    let windowTitle: String
    let windowFrame: RectJSON?
    let windows: [WindowSummaryJSON]
    let enhancedUIEnabled: Bool
    let interactiveCount: Int
    let truncated: Bool
    let elements: [ElementJSON]
    let staticTexts: [String]
    let focusPreserved: Bool
    let mousePreserved: Bool
}

struct ActionResponse: Codable {
    let ok: Bool
    let command: String
    let pid: Int32
    let appName: String
    let bundleId: String
    let index: Int
    let actionType: String
    let executedAction: String
    let matchedBy: String
    let axStatus: Int32
    let axStatusName: String
    let verifyDelayMs: Int
    let verified: Bool
    let changedFields: [String]
    let before: ElementStateJSON
    let after: ElementStateJSON?
    let beforeScroll: ScrollPositionJSON?
    let afterScroll: ScrollPositionJSON?
    let windowTitleBefore: String
    let windowTitleAfter: String
    let staticTextsDelta: [String]
    let frontmostBefore: Int32?
    let frontmostAfter: Int32?
    let focusPreserved: Bool
    let mouseBefore: PointJSON
    let mouseAfter: PointJSON
    let mousePreserved: Bool
}

struct ScreenshotResponse: Codable {
    let ok: Bool
    let command: String
    let pid: Int32
    let appName: String
    let bundleId: String
    let windowId: UInt32
    let windowTitle: String
    let isOnScreen: Bool
    let format: String
    let mimeType: String
    let originalWidth: Int
    let originalHeight: Int
    let width: Int
    let height: Int
    let bytes: Int
    let outputPath: String?
    let base64: String?
    let focusPreserved: Bool
    let mousePreserved: Bool
}

// MARK: - Utility Helpers

func emitJSON<T: Encodable>(_ value: T, exitCode: Int32 = 0) -> Never {
    let encoder = JSONEncoder()
    encoder.outputFormatting = [.withoutEscapingSlashes]
    if let data = try? encoder.encode(value), let str = String(data: data, encoding: .utf8) {
        print(str)
    } else {
        print("{\"ok\":false,\"errorCode\":\"JSON_ENCODE_FAILED\",\"message\":\"Failed to encode JSON output\"}")
    }
    fflush(stdout)
    exit(exitCode)
}

func emitError(
    command: String,
    code: String,
    message: String,
    permissionHint: String? = nil,
    details: [String: String]? = nil,
    exitCode: Int32 = 1
) -> Never {
    emitJSON(
        ErrorResponse(
            ok: false,
            command: command,
            errorCode: code,
            message: message,
            permissionHint: permissionHint,
            details: details
        ),
        exitCode: exitCode
    )
}

func parseArgs(_ args: [String]) -> (flags: Set<String>, options: [String: String], positionals: [String]) {
    var flags = Set<String>()
    var options: [String: String] = [:]
    var positionals: [String] = []
    var i = 0
    while i < args.count {
        let arg = args[i]
        if arg.hasPrefix("--") && arg.count > 2 {
            let key = String(arg.dropFirst(2))
            if let eqIdx = key.firstIndex(of: "=") {
                let k = String(key[..<eqIdx])
                let v = String(key[key.index(after: eqIdx)...])
                if knownBooleanFlags.contains(k) {
                    let lowered = v.lowercased()
                    if lowered == "true" || lowered == "1" || lowered == "yes" {
                        flags.insert(k)
                    }
                } else {
                    options[k] = v
                }
            } else if knownBooleanFlags.contains(key) {
                flags.insert(key)
            } else if knownValueOptions.contains(key) {
                if i + 1 < args.count {
                    // Consume the next argument verbatim (supports "", "-123", "-3", and values starting with "--")
                    options[key] = args[i + 1]
                    i += 1
                } else {
                    flags.insert(key)
                }
            } else if i + 1 < args.count && !args[i + 1].hasPrefix("--") {
                // Unknown option: negative numbers like -3 are treated as values, not flags
                options[key] = args[i + 1]
                i += 1
            } else {
                flags.insert(key)
            }
        } else {
            positionals.append(arg)
        }
        i += 1
    }
    return (flags, options, positionals)
}

func extraBlockedBundles() -> Set<String> {
    guard let raw = ProcessInfo.processInfo.environment["PASEO_AX_EXTRA_BLOCKED_BUNDLES"], !raw.isEmpty else {
        return []
    }
    return Set(raw.split(separator: ",").map { $0.trimmingCharacters(in: .whitespacesAndNewlines).lowercased() }.filter { !$0.isEmpty })
}

func extraBlockedNames() -> [String] {
    guard let raw = ProcessInfo.processInfo.environment["PASEO_AX_EXTRA_BLOCKED_NAMES"], !raw.isEmpty else {
        return []
    }
    return raw.split(separator: ",").map { $0.trimmingCharacters(in: .whitespacesAndNewlines).lowercased() }.filter { !$0.isEmpty }
}

func blockedReasonForApp(name: String, bundleId: String) -> String? {
    let lowerBundle = bundleId.lowercased()
    let lowerName = name.lowercased()

    if !lowerBundle.isEmpty && defaultBlockedBundleIds.contains(lowerBundle) {
        return "Sensitive app blocked by default security policy (bundleId: \(bundleId))"
    }
    if !lowerBundle.isEmpty && extraBlockedBundles().contains(lowerBundle) {
        return "App blocked by PASEO_AX_EXTRA_BLOCKED_BUNDLES (bundleId: \(bundleId))"
    }
    for kw in defaultBlockedNameKeywords {
        if lowerName == kw || lowerName.contains(kw) {
            return "Sensitive app blocked by default security policy (matched keyword: \(kw))"
        }
    }
    for kw in extraBlockedNames() {
        if lowerName == kw || lowerName.contains(kw) {
            return "App blocked by PASEO_AX_EXTRA_BLOCKED_NAMES (matched keyword: \(kw))"
        }
    }
    return nil
}

func currentMousePoint() -> PointJSON {
    let pt = NSEvent.mouseLocation
    return PointJSON(x: (pt.x * 100).rounded() / 100, y: (pt.y * 100).rounded() / 100)
}

func pointsEqual(_ a: PointJSON, _ b: PointJSON) -> Bool {
    return abs(a.x - b.x) < 0.5 && abs(a.y - b.y) < 0.5
}

func frontmostPidNow() -> Int32? {
    return NSWorkspace.shared.frontmostApplication?.processIdentifier
}

func axErrorName(_ error: AXError) -> String {
    switch error {
    case .success: return "success"
    case .failure: return "failure"
    case .illegalArgument: return "illegalArgument"
    case .invalidUIElement: return "invalidUIElement"
    case .invalidUIElementObserver: return "invalidUIElementObserver"
    case .cannotComplete: return "cannotComplete"
    case .attributeUnsupported: return "attributeUnsupported"
    case .actionUnsupported: return "actionUnsupported"
    case .notificationUnsupported: return "notificationUnsupported"
    case .notImplemented: return "notImplemented"
    case .notificationAlreadyRegistered: return "notificationAlreadyRegistered"
    case .notificationNotRegistered: return "notificationNotRegistered"
    case .apiDisabled: return "apiDisabled"
    case .noValue: return "noValue"
    case .parameterizedAttributeUnsupported: return "parameterizedAttributeUnsupported"
    case .notEnoughPrecision: return "notEnoughPrecision"
    @unknown default: return "unknown(\(error.rawValue))"
    }
}

func truncateString(_ s: String?, maxLen: Int = 240) -> String? {
    guard let s = s else { return nil }
    let trimmed = s.trimmingCharacters(in: .whitespacesAndNewlines)
    if trimmed.isEmpty { return nil }
    if trimmed.count <= maxLen { return trimmed }
    return String(trimmed.prefix(maxLen)) + "…"
}

// MARK: - AXUIElement Helpers

func axCopyValue(_ el: AXUIElement, _ attr: String) -> CFTypeRef? {
    var value: CFTypeRef?
    let err = AXUIElementCopyAttributeValue(el, attr as CFString, &value)
    guard err == .success else { return nil }
    return value
}

func axCopyString(_ el: AXUIElement, _ attr: String) -> String? {
    guard let raw = axCopyValue(el, attr) else { return nil }
    if let s = raw as? String { return s }
    if let num = raw as? NSNumber { return num.stringValue }
    return nil
}

func axCopyBool(_ el: AXUIElement, _ attr: String) -> Bool? {
    guard let raw = axCopyValue(el, attr) else { return nil }
    if let b = raw as? Bool { return b }
    if let num = raw as? NSNumber { return num.boolValue }
    return nil
}

func axCopyDouble(_ el: AXUIElement, _ attr: String) -> Double? {
    guard let raw = axCopyValue(el, attr) else { return nil }
    if let num = raw as? NSNumber { return num.doubleValue }
    return nil
}

func axCopyElements(_ el: AXUIElement, _ attr: String) -> [AXUIElement] {
    guard let raw = axCopyValue(el, attr) else { return [] }
    if let arr = raw as? [AXUIElement] { return arr }
    return []
}

func axCopyElement(_ el: AXUIElement, _ attr: String) -> AXUIElement? {
    guard let raw = axCopyValue(el, attr) else { return nil }
    if CFGetTypeID(raw) == AXUIElementGetTypeID() {
        return (raw as! AXUIElement)
    }
    return nil
}

func axCopyActions(_ el: AXUIElement) -> [String] {
    var names: CFArray?
    let err = AXUIElementCopyActionNames(el, &names)
    guard err == .success, let arr = names as? [String] else { return [] }
    return arr
}

func axIsAttributeSettable(_ el: AXUIElement, _ attr: String) -> Bool {
    var settable: DarwinBoolean = false
    let err = AXUIElementIsAttributeSettable(el, attr as CFString, &settable)
    return err == .success && settable.boolValue
}

func axCopyFrame(_ el: AXUIElement) -> RectJSON? {
    guard let posRaw = axCopyValue(el, kAXPositionAttribute),
          let sizeRaw = axCopyValue(el, kAXSizeAttribute),
          CFGetTypeID(posRaw) == AXValueGetTypeID(),
          CFGetTypeID(sizeRaw) == AXValueGetTypeID()
    else {
        return nil
    }
    var pt = CGPoint.zero
    var sz = CGSize.zero
    let posVal = posRaw as! AXValue
    let sizeVal = sizeRaw as! AXValue
    guard AXValueGetType(posVal) == .cgPoint,
          AXValueGetType(sizeVal) == .cgSize,
          AXValueGetValue(posVal, .cgPoint, &pt),
          AXValueGetValue(sizeVal, .cgSize, &sz)
    else {
        return nil
    }
    return RectJSON(
        x: (Double(pt.x) * 10).rounded() / 10,
        y: (Double(pt.y) * 10).rounded() / 10,
        width: (Double(sz.width) * 10).rounded() / 10,
        height: (Double(sz.height) * 10).rounded() / 10
    )
}

func axSafeValueString(_ el: AXUIElement, role: String) -> String? {
    if role == "AXSecureTextField" {
        return "***REDACTED***"
    }
    if let subrole = axCopyString(el, kAXSubroleAttribute), subrole == "AXSecureTextField" {
        return "***REDACTED***"
    }
    guard let raw = axCopyValue(el, kAXValueAttribute) else { return nil }
    if let s = raw as? String {
        return truncateString(s, maxLen: 200)
    }
    if let num = raw as? NSNumber {
        return num.stringValue
    }
    return nil
}

func axChildren(_ el: AXUIElement) -> [AXUIElement] {
    var children = axCopyElements(el, kAXChildrenAttribute)
    if children.isEmpty {
        children = axCopyElements(el, kAXVisibleChildrenAttribute)
    }
    if children.isEmpty {
        children = axCopyElements(el, kAXContentsAttribute)
    }
    return children
}

func readElementState(_ el: AXUIElement) -> ElementStateJSON {
    let role = axCopyString(el, kAXRoleAttribute) ?? "AXUnknown"
    return ElementStateJSON(
        role: role,
        title: truncateString(axCopyString(el, kAXTitleAttribute), maxLen: 160),
        description: truncateString(axCopyString(el, kAXDescriptionAttribute), maxLen: 160),
        value: axSafeValueString(el, role: role),
        enabled: axCopyBool(el, kAXEnabledAttribute) ?? true,
        focused: axCopyBool(el, kAXFocusedAttribute) ?? false,
        selected: axCopyBool(el, kAXSelectedAttribute),
        frame: axCopyFrame(el),
        actions: axCopyActions(el)
    )
}

func snapshotCacheDir() -> URL {
    let url = URL(fileURLWithPath: NSTemporaryDirectory(), isDirectory: true)
        .appendingPathComponent("paseo-ax-computer-use-snapshots", isDirectory: true)
    try? FileManager.default.createDirectory(at: url, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
    return url
}

func snapshotCachePath(pid: Int32) -> URL {
    return snapshotCacheDir().appendingPathComponent("pid-\(pid).json")
}

func saveSnapshotCache(_ cache: SnapshotCacheFile) {
    let encoder = JSONEncoder()
    guard let data = try? encoder.encode(cache) else { return }
    let path = snapshotCachePath(pid: cache.pid)
    try? data.write(to: path, options: .atomic)
    try? FileManager.default.setAttributes([.posixPermissions: 0o600], ofItemAtPath: path.path)
}

func loadSnapshotCache(pid: Int32) -> SnapshotCacheFile? {
    let path = snapshotCachePath(pid: pid)
    guard let data = try? Data(contentsOf: path) else { return nil }
    return try? JSONDecoder().decode(SnapshotCacheFile.self, from: data)
}

// MARK: - Tree Traversal

struct TraversalResult {
    let elements: [ElementJSON]
    let elementRefs: [Int: AXUIElement]
    let staticTexts: [String]
    let truncated: Bool
}

func isInteractiveElement(
    role: String,
    actions: [String],
    settableValue: Bool,
    frame: RectJSON?,
    el: AXUIElement
) -> Bool {
    if role == "AXScrollArea" {
        if axCopyElement(el, kAXVerticalScrollBarAttribute) != nil
            || axCopyElement(el, kAXHorizontalScrollBarAttribute) != nil
        {
            return true
        }
        if actions.contains(where: { $0.hasPrefix("AXScroll") }) {
            return true
        }
        if let f = frame, f.width >= 20 && f.height >= 20 {
            return true
        }
        return false
    }
    if interactiveRoles.contains(role) {
        return true
    }
    if settableValue {
        return true
    }
    for act in actions {
        if actionableNames.contains(act) {
            return true
        }
    }
    return false
}

func collectTree(
    root: AXUIElement,
    maxDepth: Int,
    maxNodes: Int,
    includeAll: Bool,
    includeMenuBar: Bool = false
) -> TraversalResult {
    var elements: [ElementJSON] = []
    var elementRefs: [Int: AXUIElement] = [:]
    var staticTexts: [String] = []
    var seenStaticTexts = Set<String>()
    var visitedCount = 0
    let maxVisitedTotal = max(maxNodes * 16, 4000)
    var truncated = false

    func dfs(_ node: AXUIElement, depth: Int, path: [Int]) {
        if elements.count >= maxNodes || visitedCount >= maxVisitedTotal {
            truncated = true
            return
        }

        let role = axCopyString(node, kAXRoleAttribute) ?? "AXUnknown"

        // Skip menu bar subtrees when walking app roots unless --include-menubar is explicitly requested
        if !includeMenuBar && (role == "AXMenuBar" || role == "AXMenuBarItem" || role == "AXMenuExtra") {
            return
        }

        let frame = axCopyFrame(node)
        let hasValidFrame = frame.map { $0.width > 0 && $0.height > 0 } ?? false

        // Skip invisible zero-size AXMenu / AXMenuItem nodes unless --include-all or --include-menubar is passed
        if !includeAll && !includeMenuBar && (role == "AXMenu" || role == "AXMenuItem") && !hasValidFrame {
            return
        }

        visitedCount += 1

        let subrole = axCopyString(node, kAXSubroleAttribute)
        let roleDesc = truncateString(axCopyString(node, kAXRoleDescriptionAttribute), maxLen: 80)
        let title = truncateString(axCopyString(node, kAXTitleAttribute), maxLen: 160)
        let desc = truncateString(axCopyString(node, kAXDescriptionAttribute), maxLen: 160)
        let value = axSafeValueString(node, role: role)
        let placeholder = truncateString(axCopyString(node, kAXPlaceholderValueAttribute), maxLen: 120)
        let identifier = truncateString(axCopyString(node, kAXIdentifierAttribute), maxLen: 120)
        let help = truncateString(axCopyString(node, kAXHelpAttribute), maxLen: 120)
        let enabled = axCopyBool(node, kAXEnabledAttribute) ?? true
        let focused = axCopyBool(node, kAXFocusedAttribute) ?? false
        let selected = axCopyBool(node, kAXSelectedAttribute)
        let actions = axCopyActions(node)
        let settableValue = axIsAttributeSettable(node, kAXValueAttribute)

        if role == "AXStaticText" {
            let txt = value ?? title ?? desc
            if let t = txt, !t.isEmpty, staticTexts.count < 80, !seenStaticTexts.contains(t) {
                seenStaticTexts.insert(t)
                staticTexts.append(t)
            }
        }

        let interactive = isInteractiveElement(role: role, actions: actions, settableValue: settableValue, frame: frame, el: node)
        let hasTextIdentity = (title != nil || desc != nil || value != nil || identifier != nil || placeholder != nil)
        let isCoreInputOrScroll = coreInputAndScrollRoles.contains(role)

        if (interactive || includeAll) && (hasValidFrame || hasTextIdentity || !actions.isEmpty || settableValue || isCoreInputOrScroll) {
            let idx = elements.count + 1
            let label = title ?? desc ?? placeholder ?? value ?? identifier ?? roleDesc ?? role
            let item = ElementJSON(
                index: idx,
                path: path,
                role: role,
                subrole: subrole,
                roleDescription: roleDesc,
                title: title,
                description: desc,
                label: label,
                value: value,
                placeholder: placeholder,
                identifier: identifier,
                help: help,
                enabled: enabled,
                focused: focused,
                selected: selected,
                settableValue: settableValue,
                actions: actions,
                frame: frame,
                depth: depth
            )
            elements.append(item)
            elementRefs[idx] = node
        }

        if depth >= maxDepth { return }
        let children = axChildren(node)
        for (i, child) in children.enumerated() {
            if elements.count >= maxNodes || visitedCount >= maxVisitedTotal {
                truncated = true
                break
            }
            dfs(child, depth: depth + 1, path: path + [i])
        }
    }

    dfs(root, depth: 0, path: [])
    return TraversalResult(elements: elements, elementRefs: elementRefs, staticTexts: staticTexts, truncated: truncated)
}

func resolveElementByPath(root: AXUIElement, path: [Int]) -> AXUIElement? {
    var current = root
    for idx in path {
        let children = axChildren(current)
        guard idx >= 0 && idx < children.count else { return nil }
        current = children[idx]
    }
    return current
}

struct TargetWindowSelection {
    let root: AXUIElement
    let hasWindow: Bool
    let windowTitle: String
    let windowFrame: RectJSON?
    let windows: [WindowSummaryJSON]
    let actualIndex: Int
}

func windowDefaultPriority(_ summary: WindowSummaryJSON) -> Int {
    let hasPosSize = summary.frame.map { $0.width > 0 && $0.height > 0 } ?? false
    let isStandard = (summary.subrole == "AXStandardWindow")
    let isVisible = !summary.minimized
    if isVisible && isStandard && hasPosSize { return 4 }
    if isVisible && hasPosSize { return 3 }
    if isStandard && hasPosSize { return 2 }
    if hasPosSize { return 1 }
    return 0
}

func selectTargetWindow(appEl: AXUIElement, windowIndex: Int, explicitWindowIndex: Bool = false) -> TargetWindowSelection {
    let rawWindows = axCopyElements(appEl, kAXWindowsAttribute)
    var summaries: [WindowSummaryJSON] = []
    for (idx, w) in rawWindows.enumerated() {
        let title = axCopyString(w, kAXTitleAttribute) ?? ""
        let subrole = axCopyString(w, kAXSubroleAttribute) ?? ""
        let minimized = axCopyBool(w, kAXMinimizedAttribute) ?? false
        let frame = axCopyFrame(w)
        summaries.append(WindowSummaryJSON(index: idx, title: title, subrole: subrole, minimized: minimized, frame: frame))
    }

    if !rawWindows.isEmpty {
        let chosenIndex: Int
        if explicitWindowIndex || windowIndex > 0 {
            chosenIndex = (windowIndex >= 0 && windowIndex < rawWindows.count) ? windowIndex : 0
        } else {
            // Prefer visible, non-minimized AXStandardWindow with width > 0 && height > 0
            var bestIndex = 0
            var bestScore = windowDefaultPriority(summaries[0])
            if summaries.count > 1 {
                for i in 1..<summaries.count {
                    let score = windowDefaultPriority(summaries[i])
                    if score > bestScore {
                        bestScore = score
                        bestIndex = i
                    }
                }
            }
            chosenIndex = bestIndex
        }
        let chosen = rawWindows[chosenIndex]
        return TargetWindowSelection(
            root: chosen,
            hasWindow: true,
            windowTitle: summaries[chosenIndex].title,
            windowFrame: summaries[chosenIndex].frame,
            windows: summaries,
            actualIndex: chosenIndex
        )
    }

    if let focusedWin = axCopyElement(appEl, kAXFocusedWindowAttribute) ?? axCopyElement(appEl, kAXMainWindowAttribute) {
        let title = axCopyString(focusedWin, kAXTitleAttribute) ?? ""
        let subrole = axCopyString(focusedWin, kAXSubroleAttribute) ?? ""
        let minimized = axCopyBool(focusedWin, kAXMinimizedAttribute) ?? false
        let frame = axCopyFrame(focusedWin)
        let fallbackSummary = WindowSummaryJSON(index: 0, title: title, subrole: subrole, minimized: minimized, frame: frame)
        return TargetWindowSelection(
            root: focusedWin,
            hasWindow: true,
            windowTitle: title,
            windowFrame: frame,
            windows: [fallbackSummary],
            actualIndex: 0
        )
    }

    return TargetWindowSelection(
        root: appEl,
        hasWindow: false,
        windowTitle: "",
        windowFrame: nil,
        windows: [],
        actualIndex: 0
    )
}

func countWindowsByPid() -> [Int32: Int] {
    var counts: [Int32: Int] = [:]
    guard let list = CGWindowListCopyWindowInfo([.optionAll, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]] else {
        return counts
    }
    for info in list {
        guard let pidNum = info[kCGWindowOwnerPID as String] as? NSNumber else { continue }
        let layer = (info[kCGWindowLayer as String] as? NSNumber)?.intValue ?? 0
        if layer != 0 { continue }
        if let bounds = info[kCGWindowBounds as String] as? [String: Any],
           let w = (bounds["Width"] as? NSNumber)?.doubleValue,
           let h = (bounds["Height"] as? NSNumber)?.doubleValue,
           w >= 20 && h >= 20 {
            counts[pidNum.int32Value, default: 0] += 1
        }
    }
    return counts
}

// MARK: - Subcommands

func runCheckPermissions() -> Never {
    let axTrusted = AXIsProcessTrusted()
    let srGranted = CGPreflightScreenCaptureAccess()
    let front = NSWorkspace.shared.frontmostApplication
    var hints: [String] = []
    if !axTrusted {
        hints.append("请前往「系统设置 → 隐私与安全性 → 辅助功能」勾选 Paseo 或当前终端。")
    }
    if !srGranted {
        hints.append("请前往「系统设置 → 隐私与安全性 → 屏幕录制」勾选 Paseo 或当前终端。")
    }
    emitJSON(CheckPermissionsResponse(
        ok: true,
        command: "check-permissions",
        permissions: PermissionsJSON(accessibility: axTrusted, screenRecording: srGranted),
        osVersion: ProcessInfo.processInfo.operatingSystemVersionString,
        frontmostApp: front?.localizedName,
        frontmostPid: front?.processIdentifier,
        hint: hints.isEmpty ? nil : hints.joined(separator: " ")
    ))
}

func runListApps(flags: Set<String>) -> Never {
    let includeAccessory = flags.contains("include-accessory")
    let windowCounts = countWindowsByPid()
    let frontPid = frontmostPidNow()

    var apps: [AppInfoJSON] = []
    for app in NSWorkspace.shared.runningApplications {
        if app.isTerminated { continue }
        if app.processIdentifier <= 0 { continue }
        if !includeAccessory && app.activationPolicy != .regular { continue }
        let name = app.localizedName ?? app.bundleIdentifier ?? "PID \(app.processIdentifier)"
        let bundleId = app.bundleIdentifier ?? ""
        let reason = blockedReasonForApp(name: name, bundleId: bundleId)
        apps.append(AppInfoJSON(
            name: name,
            bundleId: bundleId,
            pid: app.processIdentifier,
            isActive: app.isActive,
            isHidden: app.isHidden,
            windowCount: windowCounts[app.processIdentifier] ?? 0,
            blocked: reason != nil,
            blockedReason: reason
        ))
    }

    apps.sort { lhs, rhs in
        if lhs.isActive != rhs.isActive { return lhs.isActive }
        return lhs.name.localizedCaseInsensitiveCompare(rhs.name) == .orderedAscending
    }

    emitJSON(ListAppsResponse(
        ok: true,
        command: "list-apps",
        permissions: PermissionsJSON(
            accessibility: AXIsProcessTrusted(),
            screenRecording: CGPreflightScreenCaptureAccess()
        ),
        frontmostPid: frontPid,
        count: apps.count,
        apps: apps
    ))
}

func requireTargetApp(command: String, options: [String: String]) -> NSRunningApplication {
    guard let pidStr = options["pid"], let pid = Int32(pidStr), pid > 0 else {
        emitError(command: command, code: "INVALID_ARGUMENTS", message: "Missing or invalid required argument: --pid <pid>")
    }
    guard let app = NSRunningApplication(processIdentifier: pid), !app.isTerminated else {
        emitError(command: command, code: "APP_NOT_FOUND", message: "No running application found for pid \(pid)")
    }
    let name = app.localizedName ?? ""
    let bundleId = app.bundleIdentifier ?? ""
    if let reason = blockedReasonForApp(name: name, bundleId: bundleId) {
        emitError(
            command: command,
            code: "APP_BLOCKED",
            message: reason,
            details: ["pid": "\(pid)", "appName": name, "bundleId": bundleId]
        )
    }
    return app
}

func runSnapshot(flags: Set<String>, options: [String: String]) -> Never {
    let command = "snapshot"
    guard AXIsProcessTrusted() else {
        emitError(
            command: command,
            code: "ACCESSIBILITY_DENIED",
            message: "macOS Accessibility permission is not granted for this process.",
            permissionHint: "打开「系统设置 → 隐私与安全性 → 辅助功能」，启用 Paseo（或当前终端）后重试。"
        )
    }

    let app = requireTargetApp(command: command, options: options)
    let pid = app.processIdentifier
    let appName = app.localizedName ?? "PID \(pid)"
    let bundleId = app.bundleIdentifier ?? ""
    let maxDepth = min(max(Int(options["max-depth"] ?? "12") ?? 12, 1), 30)
    let maxNodes = min(max(Int(options["max-nodes"] ?? "250") ?? 250, 1), 1500)
    let explicitWindowIndex = options["window-index"] != nil
    let windowIndex = max(Int(options["window-index"] ?? "0") ?? 0, 0)
    let includeAll = flags.contains("include-all")
    let includeMenuBar = flags.contains("include-menubar")
    let disableEnhanced = flags.contains("no-enhanced-ui")

    let frontBefore = frontmostPidNow()
    let mouseBefore = currentMousePoint()

    let appEl = AXUIElementCreateApplication(pid)
    AXUIElementSetMessagingTimeout(appEl, 2.0)

    var enhancedEnabled = false
    let lowerBundle = bundleId.lowercased()
    let shouldProactivelyEnableEnhanced = !disableEnhanced && electronOrBrowserBundlePrefixes.contains { lowerBundle.hasPrefix($0) }
    if shouldProactivelyEnableEnhanced {
        let err = AXUIElementSetAttributeValue(appEl, "AXEnhancedUserInterface" as CFString, kCFBooleanTrue)
        if err == .success {
            enhancedEnabled = true
            Thread.sleep(forTimeInterval: 0.08)
        }
    }

    var target = selectTargetWindow(appEl: appEl, windowIndex: windowIndex, explicitWindowIndex: explicitWindowIndex)
    var result = collectTree(
        root: target.root,
        maxDepth: maxDepth,
        maxNodes: maxNodes,
        includeAll: includeAll,
        includeMenuBar: includeMenuBar
    )

    if !disableEnhanced && !enhancedEnabled && result.elements.count < 3 {
        let err = AXUIElementSetAttributeValue(appEl, "AXEnhancedUserInterface" as CFString, kCFBooleanTrue)
        if err == .success {
            enhancedEnabled = true
            Thread.sleep(forTimeInterval: 0.12)
            target = selectTargetWindow(appEl: appEl, windowIndex: windowIndex, explicitWindowIndex: explicitWindowIndex)
            result = collectTree(
                root: target.root,
                maxDepth: maxDepth,
                maxNodes: maxNodes,
                includeAll: includeAll,
                includeMenuBar: includeMenuBar
            )
        }
    }

    let nowMs = Int64(Date().timeIntervalSince1970 * 1000)
    let snapshotId = "snap-\(pid)-\(nowMs)"

    saveSnapshotCache(SnapshotCacheFile(
        snapshotId: snapshotId,
        timestampMs: nowMs,
        pid: pid,
        bundleId: bundleId,
        appName: appName,
        windowIndex: target.actualIndex,
        maxDepth: maxDepth,
        maxNodes: maxNodes,
        includeAll: includeAll,
        includeMenuBar: includeMenuBar,
        elements: result.elements
    ))

    let frontAfter = frontmostPidNow()
    let mouseAfter = currentMousePoint()

    emitJSON(SnapshotResponse(
        ok: true,
        command: command,
        snapshotId: snapshotId,
        pid: pid,
        appName: appName,
        bundleId: bundleId,
        isActive: app.isActive,
        hasWindow: target.hasWindow,
        windowIndex: target.actualIndex,
        windowTitle: target.windowTitle,
        windowFrame: target.windowFrame,
        windows: target.windows,
        enhancedUIEnabled: enhancedEnabled,
        interactiveCount: result.elements.count,
        truncated: result.truncated,
        elements: result.elements,
        staticTexts: result.staticTexts,
        focusPreserved: frontBefore == frontAfter,
        mousePreserved: pointsEqual(mouseBefore, mouseAfter)
    ))
}

func findScrollArea(startingAt element: AXUIElement) -> AXUIElement? {
    // 1. Walk up the ancestor chain first
    var current: AXUIElement? = element
    for _ in 0..<12 {
        guard let el = current else { break }
        let role = axCopyString(el, kAXRoleAttribute) ?? ""
        if role == "AXScrollArea"
            || axCopyElement(el, kAXVerticalScrollBarAttribute) != nil
            || axCopyElement(el, kAXHorizontalScrollBarAttribute) != nil
        {
            return el
        }
        current = axCopyElement(el, kAXParentAttribute)
    }

    // 2. Fallback: shallow BFS downward (depth <= 2) in case a wrapper container was targeted
    var queue: [(AXUIElement, Int)] = [(element, 0)]
    var visited = 0
    while !queue.isEmpty && visited < 24 {
        let (node, depth) = queue.removeFirst()
        if depth > 0 {
            visited += 1
            let role = axCopyString(node, kAXRoleAttribute) ?? ""
            if role == "AXScrollArea"
                || axCopyElement(node, kAXVerticalScrollBarAttribute) != nil
                || axCopyElement(node, kAXHorizontalScrollBarAttribute) != nil
            {
                return node
            }
        }
        if depth < 2 {
            for child in axChildren(node).prefix(12) {
                queue.append((child, depth + 1))
            }
        }
    }
    return nil
}

func readScrollPosition(_ scrollArea: AXUIElement) -> ScrollPositionJSON? {
    let vBar = axCopyElement(scrollArea, kAXVerticalScrollBarAttribute)
    let hBar = axCopyElement(scrollArea, kAXHorizontalScrollBarAttribute)
    let vVal = vBar.flatMap { axCopyDouble($0, kAXValueAttribute) }.map { ($0 * 10000).rounded() / 10000 }
    let hVal = hBar.flatMap { axCopyDouble($0, kAXValueAttribute) }.map { ($0 * 10000).rounded() / 10000 }
    if vVal == nil && hVal == nil {
        return nil
    }
    return ScrollPositionJSON(vertical: vVal, horizontal: hVal)
}

func performBackgroundScroll(target: AXUIElement, scrollArea: AXUIElement, deltaX: Double, deltaY: Double) -> (AXError, String) {
    var lastError: AXError = .actionUnsupported
    var didScroll = false
    var executedNames: [String] = []

    if deltaY != 0 {
        var didVertical = false
        if let vBar = axCopyElement(scrollArea, kAXVerticalScrollBarAttribute),
           axIsAttributeSettable(vBar, kAXValueAttribute)
        {
            let current = axCopyDouble(vBar, kAXValueAttribute) ?? 0.0
            let step = abs(deltaY) <= 1.0 ? deltaY : (deltaY * 0.08)
            let next = min(max(current + step, 0.0), 1.0)
            let err = AXUIElementSetAttributeValue(vBar, kAXValueAttribute as CFString, NSNumber(value: next))
            lastError = err
            if err == .success {
                didVertical = true
                didScroll = true
                executedNames.append("AXVerticalScrollBar.AXValue(\(String(format: "%.3f", current))->\(String(format: "%.3f", next)))")
            }
        }
        if !didVertical {
            let actName = deltaY > 0 ? "AXScrollDownByPage" : "AXScrollUpByPage"
            let err = AXUIElementPerformAction(scrollArea, actName as CFString)
            lastError = err
            if err == .success {
                didScroll = true
                executedNames.append(actName)
            }
        }
    }

    if deltaX != 0 {
        var didHorizontal = false
        if let hBar = axCopyElement(scrollArea, kAXHorizontalScrollBarAttribute),
           axIsAttributeSettable(hBar, kAXValueAttribute)
        {
            let current = axCopyDouble(hBar, kAXValueAttribute) ?? 0.0
            let step = abs(deltaX) <= 1.0 ? deltaX : (deltaX * 0.08)
            let next = min(max(current + step, 0.0), 1.0)
            let err = AXUIElementSetAttributeValue(hBar, kAXValueAttribute as CFString, NSNumber(value: next))
            lastError = err
            if err == .success {
                didHorizontal = true
                didScroll = true
                executedNames.append("AXHorizontalScrollBar.AXValue(\(String(format: "%.3f", current))->\(String(format: "%.3f", next)))")
            }
        }
        if !didHorizontal {
            let actName = deltaX > 0 ? "AXScrollRightByPage" : "AXScrollLeftByPage"
            let err = AXUIElementPerformAction(scrollArea, actName as CFString)
            lastError = err
            if err == .success {
                didScroll = true
                executedNames.append(actName)
            }
        }
    }

    if !didScroll {
        let err = AXUIElementPerformAction(target, "AXScrollToVisible" as CFString)
        if err == .success {
            return (.success, "AXScrollToVisible")
        }
        return (lastError, executedNames.isEmpty ? "AXScroll(unsupported)" : executedNames.joined(separator: ", "))
    }
    return (.success, executedNames.joined(separator: ", "))
}

func runAction(flags: Set<String>, options: [String: String]) -> Never {
    let command = "action"
    guard AXIsProcessTrusted() else {
        emitError(
            command: command,
            code: "ACCESSIBILITY_DENIED",
            message: "macOS Accessibility permission is not granted for this process.",
            permissionHint: "打开「系统设置 → 隐私与安全性 → 辅助功能」，启用 Paseo（或当前终端）后重试。"
        )
    }

    let app = requireTargetApp(command: command, options: options)
    let pid = app.processIdentifier
    let appName = app.localizedName ?? "PID \(pid)"
    let bundleId = app.bundleIdentifier ?? ""

    guard let indexStr = options["index"], let index = Int(indexStr), index >= 1 else {
        emitError(command: command, code: "INVALID_ARGUMENTS", message: "Missing or invalid required argument: --index <1-based integer>")
    }
    guard let actionType = options["type"]?.lowercased(), !actionType.isEmpty else {
        emitError(command: command, code: "INVALID_ARGUMENTS", message: "Missing required argument: --type <press|set-value|scroll|scroll-to-visible|increment|decrement|confirm|cancel|show-menu|pick|focus-element>")
    }

    let verifyDelayMs = min(max(Int(options["verify-delay-ms"] ?? "150") ?? 150, 0), 5000)
    let cached = loadSnapshotCache(pid: pid)
    let explicitWindowIndex = options["window-index"] != nil || cached != nil
    let windowIndex = max(Int(options["window-index"] ?? "") ?? cached?.windowIndex ?? 0, 0)
    let maxDepth = min(max(Int(options["max-depth"] ?? "") ?? cached?.maxDepth ?? 12, 1), 30)
    let maxNodes = min(max(Int(options["max-nodes"] ?? "") ?? cached?.maxNodes ?? 250, 1), 1500)
    let includeAll = flags.contains("include-all") || (cached?.includeAll ?? false)
    let includeMenuBar = flags.contains("include-menubar") || (cached?.includeMenuBar ?? false)

    let frontBefore = frontmostPidNow()
    let mouseBefore = currentMousePoint()

    let appEl = AXUIElementCreateApplication(pid)
    AXUIElementSetMessagingTimeout(appEl, 2.0)

    let targetWindowBefore = selectTargetWindow(appEl: appEl, windowIndex: windowIndex, explicitWindowIndex: explicitWindowIndex)
    let treeBefore = collectTree(
        root: targetWindowBefore.root,
        maxDepth: maxDepth,
        maxNodes: maxNodes,
        includeAll: includeAll,
        includeMenuBar: includeMenuBar
    )

    var targetEl: AXUIElement?
    var matchedBy = "index"

    if let direct = treeBefore.elementRefs[index] {
        targetEl = direct
        if let cachedEntry = cached?.elements.first(where: { $0.index == index }) {
            let currentRole = axCopyString(direct, kAXRoleAttribute) ?? ""
            if currentRole != cachedEntry.role {
                if let byPath = resolveElementByPath(root: targetWindowBefore.root, path: cachedEntry.path),
                   (axCopyString(byPath, kAXRoleAttribute) ?? "") == cachedEntry.role
                {
                    targetEl = byPath
                    matchedBy = "path"
                }
            }
        }
    } else if let cachedEntry = cached?.elements.first(where: { $0.index == index }),
              let byPath = resolveElementByPath(root: targetWindowBefore.root, path: cachedEntry.path)
    {
        targetEl = byPath
        matchedBy = "path"
    }

    guard let element = targetEl else {
        emitError(
            command: command,
            code: "ELEMENT_NOT_FOUND",
            message: "Element index \(index) not found in pid \(pid) (interactiveCount=\(treeBefore.elements.count)). Run snapshot again to refresh indices."
        )
    }

    let beforeState = readElementState(element)
    let staticTextsBefore = Set(treeBefore.staticTexts)

    let isScrollAction = (actionType == "scroll" || actionType == "scroll-to-visible" || actionType == "scroll_to_visible")
    let scrollAreaRef: AXUIElement? = isScrollAction ? (findScrollArea(startingAt: element) ?? element) : nil
    let beforeScroll: ScrollPositionJSON? = scrollAreaRef.flatMap { readScrollPosition($0) }

    var axErr: AXError = .failure
    var executedAction = actionType

    switch actionType {
    case "press", "click":
        let supported = Set(beforeState.actions)
        if supported.contains(kAXPressAction) || supported.isEmpty {
            axErr = AXUIElementPerformAction(element, kAXPressAction as CFString)
            executedAction = kAXPressAction
        }
        if axErr != .success && supported.contains(kAXConfirmAction) {
            axErr = AXUIElementPerformAction(element, kAXConfirmAction as CFString)
            executedAction = kAXConfirmAction
        }
        if axErr != .success && supported.contains(kAXPickAction) {
            axErr = AXUIElementPerformAction(element, kAXPickAction as CFString)
            executedAction = kAXPickAction
        }
    case "set-value", "set_value":
        guard let rawVal = options["value"] else {
            emitError(command: command, code: "INVALID_ARGUMENTS", message: "set-value requires --value <string>")
        }
        if beforeState.role == "AXSecureTextField" || axCopyString(element, kAXSubroleAttribute) == "AXSecureTextField" {
            emitError(command: command, code: "SECURE_FIELD_BLOCKED", message: "Refusing to set value on AXSecureTextField for security.")
        }
        if beforeState.role == "AXCheckBox" || beforeState.role == "AXSwitch" {
            let lowered = rawVal.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
            let wantOn = (lowered == "true" || lowered == "1" || lowered == "yes" || lowered == "on")
            let wantInt = wantOn ? 1 : 0
            if axIsAttributeSettable(element, kAXValueAttribute) {
                axErr = AXUIElementSetAttributeValue(element, kAXValueAttribute as CFString, NSNumber(value: wantInt))
                executedAction = "AXSetAttributeValue(AXValue=\(wantInt))"
            }
            if axErr != .success {
                let currentInt = Int(beforeState.value ?? "") ?? 0
                if currentInt == wantInt {
                    axErr = .success
                    executedAction = "AXValue(already=\(wantInt))"
                } else {
                    axErr = AXUIElementPerformAction(element, kAXPressAction as CFString)
                    executedAction = "AXPress(toggle->\(wantInt))"
                }
            }
        } else {
            guard axIsAttributeSettable(element, kAXValueAttribute) else {
                emitError(
                    command: command,
                    code: "ATTRIBUTE_NOT_SETTABLE",
                    message: "Element index \(index) (\(beforeState.role)) does not allow setting AXValue."
                )
            }
            if beforeState.role == "AXSlider" || beforeState.role == "AXIncrementor" {
                if let num = Double(rawVal) {
                    axErr = AXUIElementSetAttributeValue(element, kAXValueAttribute as CFString, NSNumber(value: num))
                    executedAction = "AXSetAttributeValue(AXValue=\(num))"
                } else {
                    emitError(command: command, code: "INVALID_ARGUMENTS", message: "Slider/Incrementor requires numeric --value")
                }
            } else {
                axErr = AXUIElementSetAttributeValue(element, kAXValueAttribute as CFString, rawVal as CFString)
                executedAction = "AXSetAttributeValue(AXValue)"
            }
        }
    case "scroll":
        let deltaX = Double(options["delta-x"] ?? "0") ?? 0
        let deltaY = Double(options["delta-y"] ?? "3") ?? 3
        let scrollArea = scrollAreaRef ?? element
        (axErr, executedAction) = performBackgroundScroll(target: element, scrollArea: scrollArea, deltaX: deltaX, deltaY: deltaY)
    case "scroll-to-visible", "scroll_to_visible":
        axErr = AXUIElementPerformAction(element, "AXScrollToVisible" as CFString)
        executedAction = "AXScrollToVisible"
    case "increment":
        axErr = AXUIElementPerformAction(element, kAXIncrementAction as CFString)
        executedAction = kAXIncrementAction
    case "decrement":
        axErr = AXUIElementPerformAction(element, kAXDecrementAction as CFString)
        executedAction = kAXDecrementAction
    case "confirm":
        axErr = AXUIElementPerformAction(element, kAXConfirmAction as CFString)
        executedAction = kAXConfirmAction
    case "cancel":
        axErr = AXUIElementPerformAction(element, kAXCancelAction as CFString)
        executedAction = kAXCancelAction
    case "show-menu", "show_menu":
        axErr = AXUIElementPerformAction(element, kAXShowMenuAction as CFString)
        executedAction = kAXShowMenuAction
    case "pick":
        axErr = AXUIElementPerformAction(element, kAXPickAction as CFString)
        executedAction = kAXPickAction
    case "focus-element", "focus_element":
        axErr = AXUIElementSetAttributeValue(element, kAXFocusedAttribute as CFString, kCFBooleanTrue)
        executedAction = "AXSetAttributeValue(AXFocused=true)"
    default:
        emitError(command: command, code: "UNSUPPORTED_ACTION", message: "Unsupported action type: \(actionType)")
    }

    if verifyDelayMs > 0 {
        Thread.sleep(forTimeInterval: Double(verifyDelayMs) / 1000.0)
    }

    // Re-read post-action state without touching focus or mouse
    let targetWindowAfter = selectTargetWindow(appEl: appEl, windowIndex: windowIndex, explicitWindowIndex: explicitWindowIndex)
    let treeAfter = collectTree(
        root: targetWindowAfter.root,
        maxDepth: maxDepth,
        maxNodes: min(maxNodes, 120),
        includeAll: false,
        includeMenuBar: includeMenuBar
    )
    let afterState: ElementStateJSON? = readElementState(element)
    let afterScroll: ScrollPositionJSON? = scrollAreaRef.flatMap { readScrollPosition($0) }

    var changedFields: [String] = []
    if let after = afterState {
        if beforeState.value != after.value { changedFields.append("value") }
        if beforeState.title != after.title { changedFields.append("title") }
        if beforeState.enabled != after.enabled { changedFields.append("enabled") }
        if beforeState.focused != after.focused { changedFields.append("focused") }
        if beforeState.selected != after.selected { changedFields.append("selected") }
        if beforeState.description != after.description { changedFields.append("description") }
    }
    if let bs = beforeScroll, let `as` = afterScroll {
        var scrollChanged = false
        if let bv = bs.vertical, let av = `as`.vertical, abs(bv - av) > 0.0001 {
            scrollChanged = true
            changedFields.append("scrollVertical")
        }
        if let bh = bs.horizontal, let ah = `as`.horizontal, abs(bh - ah) > 0.0001 {
            scrollChanged = true
            changedFields.append("scrollHorizontal")
        }
        if scrollChanged {
            changedFields.append("beforeScroll")
            changedFields.append("afterScroll")
        }
    }
    if targetWindowBefore.windowTitle != targetWindowAfter.windowTitle {
        changedFields.append("windowTitle")
    }
    let newStaticTexts = treeAfter.staticTexts.filter { !staticTextsBefore.contains($0) }
    if !newStaticTexts.isEmpty {
        changedFields.append("staticTexts")
    }

    let frontAfter = frontmostPidNow()
    let mouseAfter = currentMousePoint()
    let focusPreserved = (frontBefore == frontAfter)
    let mousePreserved = pointsEqual(mouseBefore, mouseAfter)

    let ok = (axErr == .success)
    let verified: Bool
    if !ok {
        verified = false
    } else if actionType == "set-value" || actionType == "set_value" {
        let expected = options["value"] ?? ""
        if beforeState.role == "AXCheckBox" || beforeState.role == "AXSwitch" {
            let lowered = expected.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
            let want = (lowered == "true" || lowered == "1" || lowered == "yes" || lowered == "on") ? "1" : "0"
            verified = (afterState?.value == want)
        } else if beforeState.role == "AXSlider" || beforeState.role == "AXIncrementor" {
            if let expD = Double(expected), let actD = Double(afterState?.value ?? "") {
                verified = abs(expD - actD) <= max(0.01, abs(expD) * 0.001)
            } else {
                verified = (afterState?.value == expected)
            }
        } else {
            verified = (afterState?.value == truncateString(expected, maxLen: 200)) || (expected.isEmpty && afterState?.value == nil)
        }
    } else {
        verified = true
    }

    emitJSON(ActionResponse(
        ok: ok,
        command: command,
        pid: pid,
        appName: appName,
        bundleId: bundleId,
        index: index,
        actionType: actionType,
        executedAction: executedAction,
        matchedBy: matchedBy,
        axStatus: axErr.rawValue,
        axStatusName: axErrorName(axErr),
        verifyDelayMs: verifyDelayMs,
        verified: verified,
        changedFields: changedFields,
        before: beforeState,
        after: afterState,
        beforeScroll: beforeScroll,
        afterScroll: afterScroll,
        windowTitleBefore: targetWindowBefore.windowTitle,
        windowTitleAfter: targetWindowAfter.windowTitle,
        staticTextsDelta: Array(newStaticTexts.prefix(20)),
        frontmostBefore: frontBefore,
        frontmostAfter: frontAfter,
        focusPreserved: focusPreserved,
        mouseBefore: mouseBefore,
        mouseAfter: mouseAfter,
        mousePreserved: mousePreserved
    ), exitCode: ok ? 0 : 1)
}

func encodeCGImage(_ image: CGImage, format: String, quality: Double) -> (data: Data, mimeType: String, finalFormat: String)? {
    let mutableData = NSMutableData()
    let isPng = (format.lowercased() == "png")
    let uti = (isPng ? UTType.png.identifier : UTType.jpeg.identifier) as CFString
    guard let dest = CGImageDestinationCreateWithData(mutableData, uti, 1, nil) else {
        return nil
    }
    var props: [CFString: Any] = [:]
    if !isPng {
        props[kCGImageDestinationLossyCompressionQuality] = min(max(quality, 0.1), 1.0)
    }
    CGImageDestinationAddImage(dest, image, props as CFDictionary)
    guard CGImageDestinationFinalize(dest) else {
        return nil
    }
    return (mutableData as Data, isPng ? "image/png" : "image/jpeg", isPng ? "png" : "jpeg")
}

func runScreenshot(flags: Set<String>, options: [String: String]) async -> Never {
    let command = "screenshot"
    let app = requireTargetApp(command: command, options: options)
    let pid = app.processIdentifier
    let appName = app.localizedName ?? "PID \(pid)"
    let bundleId = app.bundleIdentifier ?? ""

    guard CGPreflightScreenCaptureAccess() else {
        emitError(
            command: command,
            code: "SCREEN_RECORDING_DENIED",
            message: "macOS Screen Recording permission is not granted for this process.",
            permissionHint: "打开「系统设置 → 隐私与安全性 → 屏幕录制」，启用 Paseo（或当前终端）并重启后重试。"
        )
    }

    let maxWidth = min(max(Int(options["max-width"] ?? "1280") ?? 1280, 256), 3840)
    let quality = min(max(Double(options["quality"] ?? "0.72") ?? 0.72, 0.1), 1.0)
    let format = (options["format"] ?? "jpeg").lowercased()
    let windowIndex = max(Int(options["window-index"] ?? "0") ?? 0, 0)
    let outputPath = options["output"]
    let omitBase64 = flags.contains("no-base64")

    let frontBefore = frontmostPidNow()
    let mouseBefore = currentMousePoint()

    do {
        // onScreenWindowsOnly: false lets ScreenCaptureKit find occluded / background windows
        let content = try await SCShareableContent.excludingDesktopWindows(false, onScreenWindowsOnly: false)
        let appWindows = content.windows.filter { win in
            guard let owner = win.owningApplication else { return false }
            return owner.processID == pid
        }

        let normalWindows = appWindows.filter { $0.windowLayer == 0 && $0.frame.width >= 40 && $0.frame.height >= 40 }
        let candidates = (normalWindows.isEmpty ? appWindows : normalWindows).sorted { lhs, rhs in
            let lArea = lhs.frame.width * lhs.frame.height
            let rArea = rhs.frame.width * rhs.frame.height
            return lArea > rArea
        }

        guard !candidates.isEmpty else {
            emitError(
                command: command,
                code: "NO_WINDOW_FOUND",
                message: "No capturable windows found for pid \(pid) (\(appName)). Ensure the app has at least one open window."
            )
        }

        let chosen = candidates[min(windowIndex, candidates.count - 1)]
        let origW = max(Int(chosen.frame.width.rounded()), 1)
        let origH = max(Int(chosen.frame.height.rounded()), 1)

        // Compute compressed target pixel dimensions preserving aspect ratio
        let scale: Double
        if origW > maxWidth {
            scale = Double(maxWidth) / Double(origW)
        } else {
            scale = 1.0
        }
        let targetW = max(Int((Double(origW) * scale).rounded()), 1)
        let targetH = max(Int((Double(origH) * scale).rounded()), 1)

        // desktopIndependentWindow captures the window cleanly even when occluded behind other windows!
        let filter = SCContentFilter(desktopIndependentWindow: chosen)
        let config = SCStreamConfiguration()
        config.width = targetW
        config.height = targetH
        config.showsCursor = false
        config.scalesToFit = true
        config.captureResolution = .best

        let cgImage = try await SCScreenshotManager.captureImage(contentFilter: filter, configuration: config)
        guard let encoded = encodeCGImage(cgImage, format: format, quality: quality) else {
            emitError(command: command, code: "IMAGE_ENCODE_FAILED", message: "Failed to encode captured window image.")
        }

        if let out = outputPath, !out.isEmpty {
            let outURL = URL(fileURLWithPath: out)
            try FileManager.default.createDirectory(at: outURL.deletingLastPathComponent(), withIntermediateDirectories: true)
            try encoded.data.write(to: outURL, options: .atomic)
        }

        let frontAfter = frontmostPidNow()
        let mouseAfter = currentMousePoint()

        emitJSON(ScreenshotResponse(
            ok: true,
            command: command,
            pid: pid,
            appName: appName,
            bundleId: bundleId,
            windowId: chosen.windowID,
            windowTitle: chosen.title ?? "",
            isOnScreen: chosen.isOnScreen,
            format: encoded.finalFormat,
            mimeType: encoded.mimeType,
            originalWidth: origW,
            originalHeight: origH,
            width: cgImage.width,
            height: cgImage.height,
            bytes: encoded.data.count,
            outputPath: outputPath,
            base64: omitBase64 ? nil : encoded.data.base64EncodedString(),
            focusPreserved: frontBefore == frontAfter,
            mousePreserved: pointsEqual(mouseBefore, mouseAfter)
        ))
    } catch {
        emitError(
            command: command,
            code: "SCREENSHOT_FAILED",
            message: "Failed to capture window for pid \(pid): \(error.localizedDescription)",
            permissionHint: "请确认「系统设置 → 隐私与安全性 → 屏幕录制」已放行 Paseo 或当前终端。"
        )
    }
}

// MARK: - Main Entry Point

@main
struct AXHelperCLI {
    static func main() async {
        let rawArgs = Array(CommandLine.arguments.dropFirst())
        guard let subcommand = rawArgs.first?.lowercased() else {
            emitError(
                command: "help",
                code: "USAGE",
                message: "Usage: ax-helper <list-apps|snapshot|action|screenshot|check-permissions> [options]"
            )
        }

        let parsed = parseArgs(Array(rawArgs.dropFirst()))

        switch subcommand {
        case "check-permissions", "permissions":
            runCheckPermissions()
        case "list-apps":
            runListApps(flags: parsed.flags)
        case "snapshot":
            runSnapshot(flags: parsed.flags, options: parsed.options)
        case "action":
            runAction(flags: parsed.flags, options: parsed.options)
        case "screenshot":
            await runScreenshot(flags: parsed.flags, options: parsed.options)
        default:
            emitError(
                command: subcommand,
                code: "UNKNOWN_COMMAND",
                message: "Unknown subcommand '\(subcommand)'. Supported: list-apps, snapshot, action, screenshot, check-permissions."
            )
        }
    }
}
