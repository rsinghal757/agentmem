/**
 * Registers production teardown handlers that clear in-memory account secrets
 * and stop sync when the active account changes or signs out.
 */

import { registerAccountTeardown } from "./account-scope";
import { clearNostrSignerForAccountTeardown } from "@/lib/nostr/signer";
import { lockVaultKeySessionForAccountTeardown } from "@/lib/crypto/vault-session";
import { destroyRelayPublishersForAccountTeardown } from "@/lib/nostr/sync/sync-coordinator";
import { destroyMultiDevicePublishersForAccountTeardown } from "@/lib/nostr/sync/multi-device-sync";
import { resetRelaySyncRuntime } from "@/lib/nostr/sync/sync-runtime-state";
import { resetRelayDecryptQuarantine } from "@/lib/nostr/sync/relay-decrypt-quarantine";
import { cancelScheduledOutboxRetry } from "@/lib/nostr/sync/outbox-retry-scheduler";
import { stopClientRelaySyncLifecycle } from "@/lib/vault/client/relay-sync-lifecycle";
import { invalidateClientVaultStorageForAccountTeardown } from "@/lib/vault/client/local-storage";

let registered = false;

export function ensureAccountRuntimeTeardownRegistered(): void {
  if (registered) return;
  registered = true;
  registerAccountTeardown(() => {
    stopClientRelaySyncLifecycle();
    cancelScheduledOutboxRetry();
    destroyRelayPublishersForAccountTeardown();
    destroyMultiDevicePublishersForAccountTeardown();
    resetRelaySyncRuntime();
    resetRelayDecryptQuarantine();
    clearNostrSignerForAccountTeardown();
    lockVaultKeySessionForAccountTeardown();
    invalidateClientVaultStorageForAccountTeardown();
  });
}
