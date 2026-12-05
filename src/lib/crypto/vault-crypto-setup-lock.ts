const VAULT_KEY_MUTATION_LOCK = "0xmem-vault-key-mutation";

let inProcessMutation: Promise<void> | null = null;

/** Serialize initial setup / rotation commits across tabs (Web Locks when available). */
export async function withVaultKeyMutationLock<T>(work: () => Promise<T>): Promise<T> {
  const locks = globalThis.navigator?.locks;
  if (locks?.request) {
    return locks.request(VAULT_KEY_MUTATION_LOCK, work);
  }
  while (inProcessMutation) {
    await inProcessMutation;
  }
  let release!: () => void;
  inProcessMutation = new Promise<void>((resolve) => {
    release = resolve;
  });
  try {
    return await work();
  } finally {
    release();
    inProcessMutation = null;
  }
}

/** Test-only: reset in-process lock state. */
export function resetVaultKeyMutationLockForTests(): void {
  inProcessMutation = null;
}