import { defineSettings } from "@getpaseo/plugin";
import { z } from "zod";

export const axSettingsSchema = z.object({
  enabled: z.boolean().default(true),
  injectIntoAllAgents: z.boolean().default(true),
  appendSkillPrompt: z.boolean().default(true),
  requireSnapshotBeforeAction: z.boolean().default(true),
  requireScreenshotBeforeVirtualInput: z.boolean().default(true),
  showVirtualCursor: z.boolean().default(true),
  extraBlockedBundleIds: z.string().default(""),
  extraBlockedNames: z.string().default(""),
  defaultMaxWidth: z.number().int().min(320).max(2560).default(1280),
  defaultJpegQuality: z.number().min(0.2).max(1.0).default(0.72),
  defaultVerifyDelayMs: z.number().int().min(0).max(3000).default(150),
});

export type AxSettingsSchema = typeof axSettingsSchema;
export type AxSettings = z.infer<AxSettingsSchema>;

export const axSettings = defineSettings({
  id: "general",
  scope: "host",
  version: 1,
  schema: axSettingsSchema,
});

export function parseCsvList(raw: string): string[] {
  if (!raw) return [];
  return raw
    .split(/[,\n]+/)
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0);
}
