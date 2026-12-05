import type { VaultPersistenceMode } from "@/lib/vault/client/mode";
import type { VaultToolName } from "@/lib/vault/vault-tool-names";

export const AGENTMEM_TOOL_ORIGIN_KEY = "agentmemToolOrigin";

export type AgentToolCallOrigin = {
  vaultMode: VaultPersistenceMode;
  userId: string;
  vaultCacheKey: string;
};

export type VaultSessionContext = {
  vaultMode: VaultPersistenceMode;
  userId: string;
  vaultCacheKey: string;
};

export function makeToolCallOrigin(
  vaultMode: VaultPersistenceMode | null,
  userId: string | null,
  vaultCacheKey: string,
): AgentToolCallOrigin {
  return {
    vaultMode: vaultMode ?? "hosted",
    userId: userId ?? "",
    vaultCacheKey,
  };
}

export function parseToolCallOrigin(input: unknown): AgentToolCallOrigin | null {
  if (!input || typeof input !== "object") {
    return null;
  }
  const record = input as Record<string, unknown>;
  const raw = record[AGENTMEM_TOOL_ORIGIN_KEY];
  if (!raw || typeof raw !== "object") {
    return null;
  }
  const origin = raw as Record<string, unknown>;
  if (origin.vaultMode !== "local" && origin.vaultMode !== "hosted") {
    return null;
  }
  if (typeof origin.userId !== "string" || typeof origin.vaultCacheKey !== "string") {
    return null;
  }
  return {
    vaultMode: origin.vaultMode,
    userId: origin.userId,
    vaultCacheKey: origin.vaultCacheKey,
  };
}

export function withToolCallOrigin(
  input: unknown,
  origin: AgentToolCallOrigin,
): Record<string, unknown> {
  const base =
    input && typeof input === "object" && !Array.isArray(input)
      ? { ...(input as Record<string, unknown>) }
      : { payload: input };
  return {
    ...base,
    [AGENTMEM_TOOL_ORIGIN_KEY]: origin,
  };
}

export function stripToolCallOrigin(input: unknown): unknown {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    return input;
  }
  const record = { ...(input as Record<string, unknown>) };
  delete record[AGENTMEM_TOOL_ORIGIN_KEY];
  if ("payload" in record && Object.keys(record).length === 1) {
    return record.payload;
  }
  return record;
}

export function originsMatch(
  origin: AgentToolCallOrigin,
  current: VaultSessionContext,
): boolean {
  return (
    origin.vaultMode === current.vaultMode &&
    origin.userId === current.userId &&
    origin.vaultCacheKey === current.vaultCacheKey
  );
}

export type ApprovedMutationExecution =
  | { action: "execute_local" }
  | { action: "wait_hosted" }
  | { action: "refuse"; reason: string };

export function resolveApprovedMutationExecution(options: {
  origin: AgentToolCallOrigin | null;
  current: VaultSessionContext;
  toolName: VaultToolName;
}): ApprovedMutationExecution {
  if (!options.origin) {
    return {
      action: "refuse",
      reason:
        "This approval is missing vault mode metadata and cannot be executed (reload or start a new turn).",
    };
  }
  if (options.origin.vaultMode !== options.current.vaultMode) {
    return {
      action: "refuse",
      reason: `Approval expired: this ${options.toolName} call was started in ${options.origin.vaultMode} mode.`,
    };
  }
  if (!originsMatch(options.origin, options.current)) {
    return {
      action: "refuse",
      reason:
        "Approval expired: vault session changed since this tool call was started.",
    };
  }
  if (options.origin.vaultMode === "local") {
    return { action: "execute_local" };
  }
  return { action: "wait_hosted" };
}

export function canExecutePendingWriteApproval(
  pending: {
    originVaultMode: VaultPersistenceMode | null;
    originUserId: string;
    originVaultCacheKey: string;
  },
  current: VaultSessionContext,
): { ok: true } | { ok: false; reason: string } {
  if (pending.originVaultMode === null) {
    return {
      ok: false,
      reason:
        "Overwrite approval is missing vault mode metadata and cannot be executed after reload.",
    };
  }
  const origin: AgentToolCallOrigin = {
    vaultMode: pending.originVaultMode,
    userId: pending.originUserId,
    vaultCacheKey: pending.originVaultCacheKey,
  };
  if (!originsMatch(origin, current)) {
    return {
      ok: false,
      reason: `Overwrite approval expired (started in ${pending.originVaultMode} mode).`,
    };
  }
  if (pending.originVaultMode !== "local") {
    return {
      ok: false,
      reason: "Hosted overwrite approvals must be completed in hosted mode.",
    };
  }
  return { ok: true };
}

export function canExecutePendingLocalToolApproval(
  pending: {
    originVaultMode: VaultPersistenceMode | null;
    originUserId: string;
    originVaultCacheKey: string;
  },
  current: VaultSessionContext,
): { ok: true } | { ok: false; reason: string } {
  if (pending.originVaultMode === null) {
    return {
      ok: false,
      reason:
        "Approval is missing vault mode metadata and cannot be executed after reload.",
    };
  }
  const origin: AgentToolCallOrigin = {
    vaultMode: pending.originVaultMode,
    userId: pending.originUserId,
    vaultCacheKey: pending.originVaultCacheKey,
  };
  if (!originsMatch(origin, current)) {
    return {
      ok: false,
      reason: `Approval expired (started in ${pending.originVaultMode} mode).`,
    };
  }
  if (pending.originVaultMode !== "local") {
    return {
      ok: false,
      reason: "This approval must be completed in local vault mode.",
    };
  }
  return { ok: true };
}

export const APPROVAL_VAULT_MODE_EXPIRED_ERROR =
  "Approval expired because vault mode changed or origin metadata was lost.";