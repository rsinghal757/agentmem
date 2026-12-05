import type { VaultToolName } from "@/lib/vault/vault-tool-names";
import type { VaultPersistenceMode } from "@/lib/vault/client/mode";
import {
  vaultDeleteInputSchema,
  vaultLinkInputSchema,
} from "@/lib/vault/vault-tool-schemas";
import { stripToolCallOrigin } from "./tool-call-origin";

export type PendingLocalToolApproval = {
  threadId: string;
  toolCallId: string;
  toolName: Extract<VaultToolName, "vault_delete" | "vault_link">;
  originVaultMode: VaultPersistenceMode | null;
  originUserId: string;
  originVaultCacheKey: string;
  input: unknown;
  reason: string;
  detail: string;
};

export function pendingLocalToolApprovalStorageKey(
  threadId: string,
  toolCallId: string,
): string {
  return `${threadId}::${toolCallId}`;
}

export function describePendingLocalToolApproval(
  toolName: PendingLocalToolApproval["toolName"],
  input: unknown,
): string {
  const bare = stripToolCallOrigin(input);
  if (toolName === "vault_delete") {
    const parsed = vaultDeleteInputSchema.safeParse(bare);
    return parsed.success ? parsed.data.path : "unknown path";
  }
  const parsed = vaultLinkInputSchema.safeParse(bare);
  if (!parsed.success) {
    return "unknown link";
  }
  return `${parsed.data.fromPath} → ${parsed.data.toPath}`;
}

export function isDeferredLocalApprovalTool(
  toolName: string,
): toolName is PendingLocalToolApproval["toolName"] {
  return toolName === "vault_delete" || toolName === "vault_link";
}