import type { VaultToolName } from "@/lib/vault/vault-tool-names";

export type MutationInterpretation = {
  persisted: boolean;
  errorMessage?: string;
};

export function interpretVaultMutationOutput(
  toolName: VaultToolName,
  output: unknown,
): MutationInterpretation {
  if (output && typeof output === "object" && "success" in output) {
    const record = output as {
      success: boolean;
      error?: string;
      persisted?: boolean;
    };
    if (record.success === true) {
      return { persisted: true };
    }
    const errorMessage =
      typeof record.error === "string" && record.error.length > 0
        ? record.error
        : record.persisted === false
          ? "Edit did not persist"
          : `${toolName} failed`;
    return { persisted: false, errorMessage };
  }
  return {
    persisted: false,
    errorMessage: "Unknown or missing mutation result",
  };
}