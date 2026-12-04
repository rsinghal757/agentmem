export const VAULT_TOOL_NAMES = [
  "vault_read",
  "vault_write",
  "vault_search",
  "vault_list",
  "vault_link",
  "vault_delete",
] as const;

export type VaultToolName = (typeof VAULT_TOOL_NAMES)[number];

export function isVaultToolName(name: string): name is VaultToolName {
  return (VAULT_TOOL_NAMES as readonly string[]).includes(name);
}

/** Tools that mutate local vault storage (used to refresh vault list caches). */
export function vaultToolMutatesStorage(name: VaultToolName): boolean {
  return name === "vault_write" || name === "vault_link" || name === "vault_delete";
}