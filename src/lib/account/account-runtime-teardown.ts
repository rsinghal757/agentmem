/**
 * Registers production teardown handlers that clear in-memory account secrets
 * and stop sync when the active account changes or signs out.
 *
 * Durable local chats stay on disk under each account's chat persistence scope.
 * Logout / account switch must clear runtime secrets only — never delete chats.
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
import { clearByokCredentialSessionForAccountTeardown } from "@/lib/inference/credentials/session";

let registered = false;

export function ensureAccountRuntimeTeardownRegistered(): void {
  if (registered) return;
  registered = true;
  registerAccountTeardown(async () => {
    stopClientRelaySyncLifecycle();
    cancelScheduledOutboxRetry();
    destroyRelayPublishersForAccountTeardown();
    destroyMultiDevicePublishersForAccountTeardown();
    resetRelaySyncRuntime();
    resetRelayDecryptQuarantine();
    clearNostrSignerForAccountTeardown();
    clearByokCredentialSessionForAccountTeardown();
    lockVaultKeySessionForAccountTeardown();
    invalidateClientVaultStorageForAccountTeardown();
    // Intentionally do NOT clear IndexedDB chat scopes: durable local chats are
    // account-isolated and must survive logout / account switch.
  });
}
