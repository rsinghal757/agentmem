import { normalizeVaultPath } from "./paths";
import { isVaultToolName, type VaultToolName } from "./vault-tool-names";
import {
  vaultDeleteInputSchema,
  vaultLinkInputSchema,
  vaultWriteInputSchema,
} from "./vault-tool-schemas";

function pathFromRecord(
  record: Record<string, unknown>,
  key: string,
): string | null {
  const value = record[key];
  return typeof value === "string" && value.length > 0
    ? normalizeVaultPath(value)
    : null;
}

/** Vault paths whose `vault-file` SWR entries should refresh after a tool runs. */
export function vaultToolAffectedPaths(
  toolName: VaultToolName,
  input: unknown,
  output: unknown,
): string[] {
  const paths = new Set<string>();
  const out =
    output && typeof output === "object"
      ? (output as Record<string, unknown>)
      : null;

  switch (toolName) {
    case "vault_write": {
      const parsed = vaultWriteInputSchema.safeParse(input);
      if (parsed.success) {
        paths.add(normalizeVaultPath(parsed.data.path));
      }
      if (out) {
        const p = pathFromRecord(out, "path");
        if (p) paths.add(p);
      }
      break;
    }
    case "vault_link": {
      const parsed = vaultLinkInputSchema.safeParse(input);
      if (parsed.success) {
        paths.add(normalizeVaultPath(parsed.data.fromPath));
        paths.add(normalizeVaultPath(parsed.data.toPath));
      }
      if (out) {
        for (const key of ["fromPath", "toPath"] as const) {
          const p = pathFromRecord(out, key);
          if (p) paths.add(p);
        }
      }
      break;
    }
    case "vault_delete": {
      const parsed = vaultDeleteInputSchema.safeParse(input);
      if (parsed.success) {
        paths.add(normalizeVaultPath(parsed.data.path));
      }
      if (out) {
        const p = pathFromRecord(out, "path");
        if (p) paths.add(p);
      }
      break;
    }
    default:
      break;
  }

  return [...paths];
}

export function isVaultToolMutation(toolName: string): boolean {
  return (
    isVaultToolName(toolName) &&
    (toolName === "vault_write" ||
      toolName === "vault_link" ||
      toolName === "vault_delete")
  );
}