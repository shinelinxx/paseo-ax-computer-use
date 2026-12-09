import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";

export const diagnosticsCheckOutputSchema = z.object({
  platform: z.string(),
  isMacOS: z.boolean(),
  binaryExists: z.boolean(),
  binaryExecutable: z.boolean(),
  binaryPath: z.string(),
  binarySource: z.enum(["env", "local", "cache", "missing"]),
  mcpServerPath: z.string(),
  mcpServerExists: z.boolean(),
  permissions: z.object({
    accessibility: z.boolean(),
    screenRecording: z.boolean(),
  }),
  osVersion: z.string().nullable(),
  frontmostApp: z.string().nullable(),
  frontmostPid: z.number().int().nullable(),
  visibleAppCount: z.number().int(),
  blockedAppCount: z.number().int(),
  hint: z.string().nullable(),
  error: z.string().nullable(),
});

export type DiagnosticsCheckResult = z.infer<typeof diagnosticsCheckOutputSchema>;

export const diagnosticsCheckRpc = defineRpc({
  name: "ax.diagnostics.check",
  input: z.object({}),
  output: diagnosticsCheckOutputSchema,
});

export const rebuildBinaryOutputSchema = z.object({
  ok: z.boolean(),
  output: z.string(),
  binaryPath: z.string().nullable(),
});

export type RebuildBinaryResult = z.infer<typeof rebuildBinaryOutputSchema>;

export const rebuildBinaryRpc = defineRpc({
  name: "ax.binary.rebuild",
  input: z.object({}),
  output: rebuildBinaryOutputSchema,
});
