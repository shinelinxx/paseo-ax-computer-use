import {
  type PluginSurfaceProps,
  type SettingsState,
  useRpc,
  useSettings,
} from "@getpaseo/plugin/client";
import {
  SettingsAction,
  SettingsCard,
  SettingsInput,
  SettingsRow,
  SettingsSection,
  SettingsSwitch,
} from "@getpaseo/plugin/client/ui";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Text, View } from "react-native";
import { diagnosticsCheckRpc, rebuildBinaryRpc } from "../shared/rpc";
import {
  axSettings,
  axSettingsSchema,
  type AxSettings,
  type AxSettingsSchema,
} from "../shared/settings";

type ReadySettings = Extract<SettingsState<AxSettingsSchema>, { status: "ready" }>;

type SettingsDraft = Omit<
  AxSettings,
  "defaultMaxWidth" | "defaultJpegQuality" | "defaultVerifyDelayMs"
> & {
  defaultMaxWidth: string;
  defaultJpegQuality: string;
  defaultVerifyDelayMs: string;
};

function parseStrictInt(raw: string): number {
  const trimmed = raw.trim();
  if (!/^\d+$/.test(trimmed)) return Number.NaN;
  return Number.parseInt(trimmed, 10);
}

function parseStrictFloat(raw: string): number {
  const trimmed = raw.trim();
  if (!/^\d+(\.\d+)?$/.test(trimmed)) return Number.NaN;
  return Number.parseFloat(trimmed);
}

function toDraft(values: AxSettings): SettingsDraft {
  return {
    ...values,
    defaultMaxWidth: String(values.defaultMaxWidth),
    defaultJpegQuality: String(values.defaultJpegQuality),
    defaultVerifyDelayMs: String(values.defaultVerifyDelayMs),
  };
}

function StatusBadge({
  label,
  tone,
  theme,
}: {
  label: string;
  tone: "success" | "warning" | "danger" | "muted";
  theme: PluginSurfaceProps["theme"];
}) {
  const color =
    tone === "success"
      ? theme.colors.statusSuccess
      : tone === "warning"
        ? theme.colors.statusWarning
        : tone === "danger"
          ? theme.colors.statusDanger
          : theme.colors.foregroundMuted;

  return (
    <View
      style={{
        paddingHorizontal: 8,
        paddingVertical: 3,
        borderRadius: 999,
        borderWidth: 1,
        borderColor: color,
        backgroundColor: theme.colors.surface2,
      }}
    >
      <Text style={{ color, fontSize: 12, fontWeight: "600" }}>{label}</Text>
    </View>
  );
}

export function AxSettingsScreen({ theme, layout, host }: PluginSurfaceProps) {
  const settings = useSettings(axSettings);
  const gap = layout.compact ? 16 : 24;

  return (
    <View style={{ gap }}>
      <DiagnosticsPanel hostId={host.id} theme={theme} layout={layout} />

      {settings.status === "ready" ? (
        <PreferencesPanel key={host.id} hostId={host.id} settings={settings} gap={gap} />
      ) : (
        <SettingsSection title="AX Computer Use Settings">
          <SettingsCard>
            {settings.status === "loading" ? (
              <SettingsRow label="Loading host settings..." />
            ) : (
              <SettingsAction
                label={
                  settings.status === "invalid"
                    ? "Saved settings are invalid"
                    : "Unable to load host settings"
                }
                hint={
                  settings.status === "invalid"
                    ? "Reset to default settings to restore AX Computer Use configuration."
                    : undefined
                }
                actionLabel={settings.status === "invalid" ? "Reset defaults" : "Retry"}
                onPress={
                  settings.status === "invalid"
                    ? () => void settings.reset()
                    : () => void settings.reload()
                }
                error={settings.saveError}
                disabled={settings.saving}
              />
            )}
          </SettingsCard>
        </SettingsSection>
      )}
    </View>
  );
}

function DiagnosticsPanel({
  hostId,
  theme,
  layout,
}: {
  hostId: string;
  theme: PluginSurfaceProps["theme"];
  layout: PluginSurfaceProps["layout"];
}) {
  const checkDiagnostics = useRpc(diagnosticsCheckRpc);
  const rebuildBinary = useRpc(rebuildBinaryRpc);

  const diagnosticsQuery = useQuery({
    queryKey: ["paseo-ax-computer-use", "diagnostics", hostId],
    queryFn: () => checkDiagnostics({}),
    staleTime: 10_000,
  });

  const rebuildMutation = useMutation({
    mutationFn: () => rebuildBinary({}),
    onSuccess: () => {
      void diagnosticsQuery.refetch();
    },
  });

  const data = diagnosticsQuery.data;
  const diagFailed = diagnosticsQuery.isError && !data;
  const busy = diagnosticsQuery.isFetching || rebuildMutation.isPending;

  const binaryReady = Boolean(data?.binaryExists && data?.binaryExecutable);
  const axGranted = Boolean(data?.permissions.accessibility);
  const srGranted = Boolean(data?.permissions.screenRecording);

  return (
    <SettingsSection title="Runtime & Permission Diagnostics">
      <SettingsCard>
        <SettingsRow
          label="Swift Helper Binary (ax-helper)"
          hint={
            data
              ? `${data.binaryPath} (${data.binarySource})`
              : diagnosticsQuery.isPending
                ? "Checking binary status..."
                : "Diagnostics RPC failed"
          }
        >
          <StatusBadge
            label={
              diagnosticsQuery.isPending
                ? "Checking"
                : diagFailed
                  ? "Error"
                  : binaryReady
                    ? "Ready"
                    : "Missing"
            }
            tone={
              diagnosticsQuery.isPending
                ? "muted"
                : diagFailed
                  ? "danger"
                  : binaryReady
                    ? "success"
                    : "danger"
            }
            theme={theme}
          />
        </SettingsRow>

        <SettingsRow
          label="macOS Accessibility Permission"
          hint="Required for ax_snapshot and ax_action background UI tree control."
        >
          <StatusBadge
            label={
              diagnosticsQuery.isPending
                ? "Checking"
                : diagFailed
                  ? "Unknown"
                  : axGranted
                    ? "Granted"
                    : "Not Granted"
            }
            tone={
              diagnosticsQuery.isPending || diagFailed
                ? "muted"
                : axGranted
                  ? "success"
                  : "danger"
            }
            theme={theme}
          />
        </SettingsRow>

        <SettingsRow
          label="macOS Screen Recording Permission"
          hint="Required for ax_screenshot background window capture (ScreenCaptureKit)."
        >
          <StatusBadge
            label={
              diagnosticsQuery.isPending
                ? "Checking"
                : diagFailed
                  ? "Unknown"
                  : srGranted
                    ? "Granted"
                    : "Not Granted"
            }
            tone={
              diagnosticsQuery.isPending || diagFailed
                ? "muted"
                : srGranted
                  ? "success"
                  : "warning"
            }
            theme={theme}
          />
        </SettingsRow>

        <SettingsRow
          label="Detected Applications"
          hint={
            data
              ? `${data.osVersion ?? data.platform}${data.frontmostApp ? ` · Frontmost: ${data.frontmostApp}` : ""}`
              : "Waiting for diagnostics..."
          }
        >
          <Text
            style={{
              color: theme.colors.foreground,
              fontSize: layout.compact ? 12 : 13,
              fontWeight: "600",
            }}
          >
            {data
              ? `${data.visibleAppCount} visible / ${data.blockedAppCount} blocked`
              : "—"}
          </Text>
        </SettingsRow>

        <SettingsRow
          label="MCP Server Script"
          hint={data?.mcpServerPath ?? "mcp/server.mjs"}
        >
          <StatusBadge
            label={
              diagnosticsQuery.isPending
                ? "Checking"
                : diagFailed
                  ? "Unknown"
                  : data?.mcpServerExists
                    ? "Ready"
                    : "Missing"
            }
            tone={
              diagnosticsQuery.isPending || diagFailed
                ? "muted"
                : data?.mcpServerExists
                  ? "success"
                  : "danger"
            }
            theme={theme}
          />
        </SettingsRow>

        {(data?.hint || data?.error || diagnosticsQuery.isError) && (
          <View
            style={{
              padding: layout.compact ? 10 : 12,
              marginHorizontal: layout.compact ? 12 : 16,
              marginVertical: 8,
              borderRadius: 8,
              borderWidth: 1,
              borderColor:
                data?.error || diagnosticsQuery.isError
                  ? theme.colors.statusDanger
                  : theme.colors.statusWarning,
              backgroundColor: theme.colors.surface1,
              gap: 4,
            }}
          >
            {data?.hint ? (
              <Text style={{ color: theme.colors.foreground, fontSize: 12 }}>
                {data.hint}
              </Text>
            ) : null}
            {data?.error ? (
              <Text style={{ color: theme.colors.statusDanger, fontSize: 12 }}>
                {data.error}
              </Text>
            ) : null}
            {diagnosticsQuery.isError ? (
              <Text style={{ color: theme.colors.statusDanger, fontSize: 12 }}>
                Failed to query daemon diagnostics RPC.
              </Text>
            ) : null}
          </View>
        )}

        <SettingsAction
          label="Re-check Permissions & Status"
          hint="Run check-permissions and list-apps against the local daemon host."
          actionLabel={diagnosticsQuery.isFetching ? "Checking..." : "Re-check"}
          disabled={busy}
          onPress={() => void diagnosticsQuery.refetch()}
        />

        <SettingsAction
          label="Rebuild Swift Binary"
          hint="Recompile native/ax-helper.swift via scripts/build-swift.sh --force."
          actionLabel={rebuildMutation.isPending ? "Building..." : "Rebuild Binary"}
          disabled={busy}
          onPress={() => rebuildMutation.mutate()}
        />

        {(rebuildMutation.data || rebuildMutation.isError) && (
          <View
            style={{
              padding: layout.compact ? 10 : 12,
              marginHorizontal: layout.compact ? 12 : 16,
              marginBottom: 10,
              borderRadius: 8,
              borderWidth: 1,
              borderColor:
                !rebuildMutation.isError && rebuildMutation.data?.ok
                  ? theme.colors.statusSuccess
                  : theme.colors.statusDanger,
              backgroundColor: theme.colors.surface1,
              gap: 4,
            }}
          >
            <Text
              style={{
                color:
                  !rebuildMutation.isError && rebuildMutation.data?.ok
                    ? theme.colors.statusSuccess
                    : theme.colors.statusDanger,
                fontSize: 12,
                fontWeight: "600",
              }}
            >
              {!rebuildMutation.isError && rebuildMutation.data?.ok
                ? "Rebuild succeeded"
                : "Rebuild failed"}
            </Text>
            <Text selectable style={{ color: theme.colors.foregroundMuted, fontSize: 12 }}>
              {(
                rebuildMutation.isError
                  ? rebuildMutation.error instanceof Error
                    ? rebuildMutation.error.message
                    : "Rebuild RPC failed or timed out."
                  : (rebuildMutation.data?.output ?? "")
              ).slice(0, 2000)}
            </Text>
          </View>
        )}
      </SettingsCard>
    </SettingsSection>
  );
}

function PreferencesPanel({
  hostId,
  settings,
  gap,
}: {
  hostId: string;
  settings: ReadySettings;
  gap: number;
}) {
  const queryClient = useQueryClient();
  const [draft, setDraft] = useState<{ values: SettingsDraft; revision: string } | null>(null);
  const [formKey, setFormKey] = useState(0);

  const saved = toDraft(settings.values);
  const values = draft?.values ?? saved;
  const key = `${draft?.revision ?? settings.revision}:${formKey}`;

  const parsed = axSettingsSchema.safeParse({
    enabled: values.enabled,
    injectIntoAllAgents: values.injectIntoAllAgents,
    appendSkillPrompt: values.appendSkillPrompt,
    requireSnapshotBeforeAction: values.requireSnapshotBeforeAction,
    requireScreenshotBeforeVirtualInput: values.requireScreenshotBeforeVirtualInput,
    showVirtualCursor: values.showVirtualCursor,
    extraBlockedBundleIds: values.extraBlockedBundleIds,
    extraBlockedNames: values.extraBlockedNames,
    defaultMaxWidth: parseStrictInt(values.defaultMaxWidth),
    defaultJpegQuality: parseStrictFloat(values.defaultJpegQuality),
    defaultVerifyDelayMs: parseStrictInt(values.defaultVerifyDelayMs),
  });

  const issues = parsed.success ? {} : parsed.error.flatten().fieldErrors;
  const conflict = draft !== null && draft.revision !== settings.revision;
  const dirty =
    draft !== null &&
    (Object.keys(values) as (keyof SettingsDraft)[]).some(
      (field) => values[field] !== saved[field],
    );

  function edit<Field extends keyof SettingsDraft>(
    field: Field,
    value: SettingsDraft[Field],
  ) {
    setDraft((current) => ({
      values: { ...(current?.values ?? saved), [field]: value },
      revision: current?.revision ?? settings.revision,
    }));
  }

  async function save() {
    if (!parsed.success || !draft || conflict || settings.saving) return;
    if (await settings.save(parsed.data, draft.revision)) {
      setDraft(null);
      void queryClient.invalidateQueries({
        queryKey: ["paseo-ax-computer-use", "diagnostics", hostId],
      });
    }
  }

  function discard() {
    setDraft(null);
    setFormKey((value) => value + 1);
    void settings.reload();
  }

  return (
    <View style={{ gap }}>
      <SettingsSection title="MCP Injection & Discipline">
        <SettingsCard>
          <SettingsSwitch
            label="Enable AX Computer Use"
            hint="Master switch for injecting the 4 ax_* tools into Paseo agent sessions."
            value={values.enabled}
            onValueChange={(value) => edit("enabled", value)}
            disabled={settings.saving}
          />
          <SettingsSwitch
            label="Inject into All Interactive Agents"
            hint="Register ax_list_apps, ax_snapshot, ax_action, and ax_screenshot on all interactive Paseo agents (Antigravity, Codex, Claude, OpenCode) on open."
            value={values.injectIntoAllAgents}
            onValueChange={(value) => edit("injectIntoAllAgents", value)}
            disabled={settings.saving}
          />
          <SettingsSwitch
            label="Append Operating Rules to System Prompt"
            hint="Remind agents to follow read-before-act, semantic-first, and security blocklist rules."
            value={values.appendSkillPrompt}
            onValueChange={(value) => edit("appendSkillPrompt", value)}
            disabled={settings.saving}
          />
          <SettingsSwitch
            label="Require Snapshot Before Action"
            hint="Reject ax_action until ax_snapshot(pid) has been called within the last 120 seconds."
            value={values.requireSnapshotBeforeAction}
            onValueChange={(value) => edit("requireSnapshotBeforeAction", value)}
            disabled={settings.saving}
          />
          <SettingsSwitch
            label="Require Screenshot Before Virtual Pointer"
            hint="Reject coordinate-based ax_virtual_input actions until ax_screenshot(pid) has been captured within 120 seconds."
            value={values.requireScreenshotBeforeVirtualInput}
            onValueChange={(value) => edit("requireScreenshotBeforeVirtualInput", value)}
            disabled={settings.saving}
          />
          <SettingsSwitch
            label="Show Virtual Cursor Overlay"
            hint="Render a click-through floating virtual pointer & click ripple on visible windows during ax_virtual_input (never moves physical mouse)."
            value={values.showVirtualCursor}
            onValueChange={(value) => edit("showVirtualCursor", value)}
            disabled={settings.saving}
          />
        </SettingsCard>
      </SettingsSection>

      <SettingsSection title="Security Blocklist">
        <SettingsCard>
          <SettingsInput
            key={`extraBundles:${key}`}
            label="Extra Blocked Bundle IDs"
            hint="Comma-separated macOS bundle IDs added on top of built-in terminal/password-manager protection."
            initialValue={values.extraBlockedBundleIds}
            placeholder="e.g. com.example.banking, com.example.vault"
            onChangeText={(value) => edit("extraBlockedBundleIds", value)}
            disabled={settings.saving}
          />
          <SettingsInput
            key={`extraNames:${key}`}
            label="Extra Blocked App Name Keywords"
            hint="Comma-separated case-insensitive keywords matched against application names."
            initialValue={values.extraBlockedNames}
            placeholder="e.g. Banking, Authenticator"
            onChangeText={(value) => edit("extraBlockedNames", value)}
            disabled={settings.saving}
          />
        </SettingsCard>
      </SettingsSection>

      <SettingsSection title="Capture & Verification Defaults">
        <SettingsCard>
          <SettingsInput
            key={`maxWidth:${key}`}
            label="Default Screenshot Max Width (px)"
            hint="Integer between 320 and 2560 (default 1280)."
            initialValue={values.defaultMaxWidth}
            placeholder="1280"
            onChangeText={(value) => edit("defaultMaxWidth", value)}
            error={issues.defaultMaxWidth && "Enter an integer between 320 and 2560."}
            disabled={settings.saving}
          />
          <SettingsInput
            key={`jpegQuality:${key}`}
            label="Default JPEG Quality"
            hint="Number between 0.2 and 1.0 (default 0.72)."
            initialValue={values.defaultJpegQuality}
            placeholder="0.72"
            onChangeText={(value) => edit("defaultJpegQuality", value)}
            error={issues.defaultJpegQuality && "Enter a number between 0.2 and 1.0."}
            disabled={settings.saving}
          />
          <SettingsInput
            key={`verifyDelayMs:${key}`}
            label="Post-Action Verify Delay (ms)"
            hint="Integer between 0 and 3000 ms before reading post-action AX state (default 150)."
            initialValue={values.defaultVerifyDelayMs}
            placeholder="150"
            onChangeText={(value) => edit("defaultVerifyDelayMs", value)}
            error={issues.defaultVerifyDelayMs && "Enter an integer between 0 and 3000."}
            disabled={settings.saving}
          />

          <SettingsAction
            label="Save Settings"
            hint="Changes apply the next time an agent session opens or reloads."
            actionLabel={settings.saving ? "Saving..." : "Save"}
            disabled={!dirty || !parsed.success || conflict || settings.saving}
            onPress={() => void save()}
            error={
              conflict
                ? "Settings changed in another client. Reload before editing."
                : settings.saveError
            }
          />

          {(dirty || conflict || settings.saveError) && (
            <SettingsAction
              label="Discard Unsaved Changes"
              actionLabel="Discard"
              onPress={discard}
              disabled={settings.saving}
            />
          )}
        </SettingsCard>
      </SettingsSection>
    </View>
  );
}
