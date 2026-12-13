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
import { useAxTranslation } from "./i18n";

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
  const { t } = useAxTranslation();
  const settings = useSettings(axSettings);
  const gap = layout.compact ? 16 : 24;

  return (
    <View style={{ gap }}>
      <DiagnosticsPanel hostId={host.id} theme={theme} layout={layout} />

      {settings.status === "ready" ? (
        <PreferencesPanel key={host.id} hostId={host.id} settings={settings} gap={gap} />
      ) : (
        <SettingsSection title={t("settings.fallbackSectionTitle")}>
          <SettingsCard>
            {settings.status === "loading" ? (
              <SettingsRow label={t("settings.loading")} />
            ) : (
              <SettingsAction
                label={
                  settings.status === "invalid"
                    ? t("settings.invalidLabel")
                    : t("settings.loadErrorLabel")
                }
                hint={
                  settings.status === "invalid"
                    ? t("settings.invalidHint")
                    : undefined
                }
                actionLabel={
                  settings.status === "invalid"
                    ? t("settings.resetDefaults")
                    : t("settings.retry")
                }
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
  const { t } = useAxTranslation();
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

  const localizedHints: string[] = [];
  if (data) {
    if (!data.isMacOS) {
      localizedHints.push(t("diagnostics.hintNonMacOS"));
    } else if (!binaryReady) {
      localizedHints.push(t("diagnostics.hintBinaryMissing"));
    } else {
      if (!axGranted) localizedHints.push(t("diagnostics.hintAxDenied"));
      if (!srGranted) localizedHints.push(t("diagnostics.hintSrDenied"));
    }
  }
  const displayHint = localizedHints.length > 0 ? localizedHints.join(" ") : null;

  const osLabel = data?.osVersion ?? data?.platform ?? "";

  return (
    <SettingsSection title={t("diagnostics.sectionTitle")}>
      <SettingsCard>
        <SettingsRow
          label={t("diagnostics.binaryLabel")}
          hint={
            data
              ? `${data.binaryPath} (${data.binarySource})`
              : diagnosticsQuery.isPending
                ? t("diagnostics.binaryChecking")
                : t("diagnostics.binaryFailed")
          }
        >
          <StatusBadge
            label={
              diagnosticsQuery.isPending
                ? t("badge.checking")
                : diagFailed
                  ? t("badge.error")
                  : binaryReady
                    ? t("badge.ready")
                    : t("badge.missing")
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
          label={t("diagnostics.axPermissionLabel")}
          hint={t("diagnostics.axPermissionHint")}
        >
          <StatusBadge
            label={
              diagnosticsQuery.isPending
                ? t("badge.checking")
                : diagFailed
                  ? t("badge.unknown")
                  : axGranted
                    ? t("badge.granted")
                    : t("badge.notGranted")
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
          label={t("diagnostics.srPermissionLabel")}
          hint={t("diagnostics.srPermissionHint")}
        >
          <StatusBadge
            label={
              diagnosticsQuery.isPending
                ? t("badge.checking")
                : diagFailed
                  ? t("badge.unknown")
                  : srGranted
                    ? t("badge.granted")
                    : t("badge.notGranted")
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
          label={t("diagnostics.detectedAppsLabel")}
          hint={
            data
              ? data.frontmostApp
                ? t("diagnostics.detectedAppsFrontmost", {
                    os: osLabel,
                    app: data.frontmostApp,
                  })
                : osLabel
              : t("diagnostics.detectedAppsWaiting")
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
              ? t("diagnostics.detectedAppsCount", {
                  visible: data.visibleAppCount,
                  blocked: data.blockedAppCount,
                })
              : "—"}
          </Text>
        </SettingsRow>

        <SettingsRow
          label={t("diagnostics.mcpServerLabel")}
          hint={data?.mcpServerPath ?? "mcp/server.mjs"}
        >
          <StatusBadge
            label={
              diagnosticsQuery.isPending
                ? t("badge.checking")
                : diagFailed
                  ? t("badge.unknown")
                  : data?.mcpServerExists
                    ? t("badge.ready")
                    : t("badge.missing")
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

        {(displayHint || data?.error || diagnosticsQuery.isError) && (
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
            {displayHint ? (
              <Text style={{ color: theme.colors.foreground, fontSize: 12 }}>
                {displayHint}
              </Text>
            ) : null}
            {data?.error ? (
              <Text style={{ color: theme.colors.statusDanger, fontSize: 12 }}>
                {data.error}
              </Text>
            ) : null}
            {diagnosticsQuery.isError ? (
              <Text style={{ color: theme.colors.statusDanger, fontSize: 12 }}>
                {t("diagnostics.rpcError")}
              </Text>
            ) : null}
          </View>
        )}

        <SettingsAction
          label={t("diagnostics.recheckLabel")}
          hint={t("diagnostics.recheckHint")}
          actionLabel={
            diagnosticsQuery.isFetching
              ? t("diagnostics.recheckBusy")
              : t("diagnostics.recheckAction")
          }
          disabled={busy}
          onPress={() => void diagnosticsQuery.refetch()}
        />

        <SettingsAction
          label={t("diagnostics.rebuildLabel")}
          hint={t("diagnostics.rebuildHint")}
          actionLabel={
            rebuildMutation.isPending
              ? t("diagnostics.rebuildBusy")
              : t("diagnostics.rebuildAction")
          }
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
                ? t("diagnostics.rebuildSucceeded")
                : t("diagnostics.rebuildFailed")}
            </Text>
            <Text selectable style={{ color: theme.colors.foregroundMuted, fontSize: 12 }}>
              {(
                rebuildMutation.isError
                  ? rebuildMutation.error instanceof Error
                    ? rebuildMutation.error.message
                    : t("diagnostics.rebuildRpcError")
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
  const { t } = useAxTranslation();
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
      <SettingsSection title={t("settings.injectionSectionTitle")}>
        <SettingsCard>
          <SettingsSwitch
            label={t("settings.enabledLabel")}
            hint={t("settings.enabledHint")}
            value={values.enabled}
            onValueChange={(value) => edit("enabled", value)}
            disabled={settings.saving}
          />
          <SettingsSwitch
            label={t("settings.injectAllLabel")}
            hint={t("settings.injectAllHint")}
            value={values.injectIntoAllAgents}
            onValueChange={(value) => edit("injectIntoAllAgents", value)}
            disabled={settings.saving}
          />
          <SettingsSwitch
            label={t("settings.appendPromptLabel")}
            hint={t("settings.appendPromptHint")}
            value={values.appendSkillPrompt}
            onValueChange={(value) => edit("appendSkillPrompt", value)}
            disabled={settings.saving}
          />
          <SettingsSwitch
            label={t("settings.requireSnapshotLabel")}
            hint={t("settings.requireSnapshotHint")}
            value={values.requireSnapshotBeforeAction}
            onValueChange={(value) => edit("requireSnapshotBeforeAction", value)}
            disabled={settings.saving}
          />
          <SettingsSwitch
            label={t("settings.requireScreenshotLabel")}
            hint={t("settings.requireScreenshotHint")}
            value={values.requireScreenshotBeforeVirtualInput}
            onValueChange={(value) => edit("requireScreenshotBeforeVirtualInput", value)}
            disabled={settings.saving}
          />
          <SettingsSwitch
            label={t("settings.showVirtualCursorLabel")}
            hint={t("settings.showVirtualCursorHint")}
            value={values.showVirtualCursor}
            onValueChange={(value) => edit("showVirtualCursor", value)}
            disabled={settings.saving}
          />
        </SettingsCard>
      </SettingsSection>

      <SettingsSection title={t("settings.blocklistSectionTitle")}>
        <SettingsCard>
          <SettingsInput
            key={`extraBundles:${key}`}
            label={t("settings.extraBundlesLabel")}
            hint={t("settings.extraBundlesHint")}
            initialValue={values.extraBlockedBundleIds}
            placeholder={t("settings.extraBundlesPlaceholder")}
            onChangeText={(value) => edit("extraBlockedBundleIds", value)}
            disabled={settings.saving}
          />
          <SettingsInput
            key={`extraNames:${key}`}
            label={t("settings.extraNamesLabel")}
            hint={t("settings.extraNamesHint")}
            initialValue={values.extraBlockedNames}
            placeholder={t("settings.extraNamesPlaceholder")}
            onChangeText={(value) => edit("extraBlockedNames", value)}
            disabled={settings.saving}
          />
        </SettingsCard>
      </SettingsSection>

      <SettingsSection title={t("settings.defaultsSectionTitle")}>
        <SettingsCard>
          <SettingsInput
            key={`maxWidth:${key}`}
            label={t("settings.maxWidthLabel")}
            hint={t("settings.maxWidthHint")}
            initialValue={values.defaultMaxWidth}
            placeholder="1280"
            onChangeText={(value) => edit("defaultMaxWidth", value)}
            error={issues.defaultMaxWidth && t("settings.maxWidthError")}
            disabled={settings.saving}
          />
          <SettingsInput
            key={`jpegQuality:${key}`}
            label={t("settings.jpegQualityLabel")}
            hint={t("settings.jpegQualityHint")}
            initialValue={values.defaultJpegQuality}
            placeholder="0.72"
            onChangeText={(value) => edit("defaultJpegQuality", value)}
            error={issues.defaultJpegQuality && t("settings.jpegQualityError")}
            disabled={settings.saving}
          />
          <SettingsInput
            key={`verifyDelayMs:${key}`}
            label={t("settings.verifyDelayLabel")}
            hint={t("settings.verifyDelayHint")}
            initialValue={values.defaultVerifyDelayMs}
            placeholder="150"
            onChangeText={(value) => edit("defaultVerifyDelayMs", value)}
            error={issues.defaultVerifyDelayMs && t("settings.verifyDelayError")}
            disabled={settings.saving}
          />

          <SettingsAction
            label={t("settings.saveLabel")}
            hint={t("settings.saveHint")}
            actionLabel={
              settings.saving
                ? t("settings.savingAction")
                : t("settings.saveAction")
            }
            disabled={!dirty || !parsed.success || conflict || settings.saving}
            onPress={() => void save()}
            error={
              conflict
                ? t("settings.conflictError")
                : settings.saveError
            }
          />

          {(dirty || conflict || settings.saveError) && (
            <SettingsAction
              label={t("settings.discardLabel")}
              actionLabel={t("settings.discardAction")}
              onPress={discard}
              disabled={settings.saving}
            />
          )}
        </SettingsCard>
      </SettingsSection>
    </View>
  );
}
