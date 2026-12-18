"use client";

import { useCallback, useEffect, useState } from "react";
import { Shield } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { VaultUnlockPanel } from "@/components/vault/VaultUnlockPanel";
import { getActiveAccountUserId } from "@/lib/account/account-scope";
import { isAccountlessLocalGuestUserId } from "@/lib/account/local-guest-identity";
import { useAuth } from "@/lib/clerk/use-clerk-auth";
import { getVaultKeySession } from "@/lib/crypto/vault-session";
import { prepareLocalVaultEncryptionAtRest } from "@/lib/vault/client/encrypted-vault-at-rest";
import {
  countUnencryptedAtRestForMigration,
  purgeHostedPlaintextRevisions,
  runEncryptExistingVaultAtRest,
  type EncryptExistingVaultProgress,
} from "@/lib/vault/client/encrypt-existing-vault-at-rest";
import { useVaultSessionUnlocked } from "@/lib/vault/client/use-vault-session-unlocked";
import {
  fetchHostedEncryptionPolicy,
  hostedPolicyOutOfSync,
  syncHostedEncryptionPolicy,
  type HostedEncryptionPolicyState,
} from "@/lib/vault/client/hosted-encryption-policy";
import {
  readV1V2MigrationRuntimeSnapshot,
  resumeV1V2MigrationIfNeeded,
  subscribeV1V2MigrationRuntime,
  type V1V2MigrationRuntimeSnapshot,
} from "@/lib/vault/client/v1-v2-migration-lifecycle";
import { isClerkPublishableKeyConfigured } from "@/lib/clerk/is-clerk-configured";
import { isAcceptanceE2EClientEnabled } from "@/lib/acceptance/acceptance-mode";
import { readOfflineVaultUserId } from "@/lib/vault/client/offline-vault-user";

type PrepareAtRestFn = (userId: string) => Promise<void>;

/** Production default; tests replace via setPrepareLocalVaultEncryptionAtRestForTests. */
let prepareAtRestForSettings: PrepareAtRestFn = prepareLocalVaultEncryptionAtRest;

/** In-flight enable work — set synchronously when Enable is clicked so tests can await it. */
let lastEnablePromise: Promise<void> | null = null;

/** Test seam: spy on prepare-at-rest without bun `mock.module` ordering. */
export function setPrepareLocalVaultEncryptionAtRestForTests(
  impl: PrepareAtRestFn | null,
): void {
  prepareAtRestForSettings = impl ?? prepareLocalVaultEncryptionAtRest;
}

/** Test seam: await the Enable handler instead of polling UI/session state. */
export function getLastVaultEncryptionEnablePromiseForTests(): Promise<void> | null {
  return lastEnablePromise;
}

/** Prefer Clerk session id, then active account scope, then remembered offline id. */
export function resolveVaultEncryptionSettingsUserId(
  clerkUserId: string | null | undefined,
): string | null {
  return clerkUserId ?? getActiveAccountUserId() ?? readOfflineVaultUserId();
}

/**
 * Hosted encryption policy requires a real hosted session (Clerk cookies or
 * gated acceptance). Local-guest / signed-out clients must skip the round-trip.
 */
export function shouldSkipHostedEncryptionPolicy(input: {
  userId: string | null;
  isSignedIn?: boolean;
}): boolean {
  if (isAccountlessLocalGuestUserId(input.userId)) {
    return true;
  }
  if (isAcceptanceE2EClientEnabled()) {
    return false;
  }
  if (isClerkPublishableKeyConfigured() && input.isSignedIn !== true) {
    return true;
  }
  // Keyless / no Clerk: never attempt hosted policy (same as canAttemptHostedStorageAuth false).
  if (!isClerkPublishableKeyConfigured() && !isAcceptanceE2EClientEnabled()) {
    return true;
  }
  return false;
}

export function VaultEncryptionSettings() {
  if (!isClerkPublishableKeyConfigured()) {
    return (
      <VaultEncryptionSettingsInner
        userId={resolveVaultEncryptionSettingsUserId(null)}
        isSignedIn={false}
      />
    );
  }
  return <VaultEncryptionSettingsClerkBridge />;
}

function VaultEncryptionSettingsClerkBridge() {
  const { userId: clerkUserId, isSignedIn } = useAuth();
  const userId = resolveVaultEncryptionSettingsUserId(
    isSignedIn === true ? clerkUserId : null,
  );
  return (
    <VaultEncryptionSettingsInner
      userId={userId}
      isSignedIn={isSignedIn === true}
    />
  );
}

function VaultEncryptionSettingsInner({
  userId,
  isSignedIn,
}: {
  userId: string | null;
  isSignedIn: boolean;
}) {
  const user = userId ? { id: userId } : null;
  const session = getVaultKeySession();
  const skipHostedPolicy = shouldSkipHostedEncryptionPolicy({
    userId,
    isSignedIn,
  });
  const [enabled, setEnabled] = useState(false);
  const unlocked = useVaultSessionUnlocked();
  const [passphrase, setPassphrase] = useState("");
  const [confirmPassphrase, setConfirmPassphrase] = useState("");
  const [ackLockout, setAckLockout] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [serverFlag, setServerFlag] = useState<HostedEncryptionPolicyState | null>(null);
  const [serverSyncError, setServerSyncError] = useState<string | null>(null);
  const [exportedWrap, setExportedWrap] = useState<string | null>(null);
  const [importWrapJson, setImportWrapJson] = useState("");
  const [importPassphrase, setImportPassphrase] = useState("");
  const [unencryptedCount, setUnencryptedCount] = useState<number | null>(null);
  const [migrateProgress, setMigrateProgress] = useState<EncryptExistingVaultProgress | null>(
    null,
  );
  const [v1v2Snapshot, setV1v2Snapshot] = useState<V1V2MigrationRuntimeSnapshot>(() =>
    readV1V2MigrationRuntimeSnapshot(),
  );
  const [purgeConfirm, setPurgeConfirm] = useState(false);

  const refresh = useCallback(() => {
    setEnabled(session.isEncryptionEnabled());
  }, [session]);

  const refreshUnencryptedCount = useCallback(async () => {
    if (!user?.id || !session.isEncryptionEnabled()) {
      setUnencryptedCount(null);
      return;
    }
    try {
      const counts = await countUnencryptedAtRestForMigration(
        user.id,
        serverFlag?.atRestEncryptionEnabled === true,
      );
      setUnencryptedCount(counts.total);
    } catch {
      setUnencryptedCount(null);
    }
  }, [session, user?.id, serverFlag?.atRestEncryptionEnabled]);

  const loadServerPolicy = useCallback(async () => {
    // Local-first guests / signed-out cannot authorize hosted storage — skip.
    if (skipHostedPolicy) {
      setServerFlag(null);
      setServerSyncError(null);
      return;
    }
    const result = await fetchHostedEncryptionPolicy();
    if (result.ok) {
      setServerFlag(result.state);
      setServerSyncError(null);
    } else if (session.isEncryptionEnabled()) {
      setServerSyncError(result.message);
    }
  }, [session, skipHostedPolicy]);

  useEffect(() => {
    refresh();
    void loadServerPolicy();
    void refreshUnencryptedCount();
  }, [refresh, loadServerPolicy, refreshUnencryptedCount]);

  useEffect(() => subscribeV1V2MigrationRuntime(setV1v2Snapshot), []);

  useEffect(() => {
    if (unlocked) {
      void refreshUnencryptedCount();
    }
  }, [unlocked, refreshUnencryptedCount]);

  const outOfSync =
    !skipHostedPolicy && hostedPolicyOutOfSync(enabled, serverFlag);

  async function retryServerPolicySync() {
    if (skipHostedPolicy) {
      return;
    }
    setBusy(true);
    setError(null);
    setServerSyncError(null);
    const result = await syncHostedEncryptionPolicy(true);
    setBusy(false);
    if (result.ok) {
      setServerFlag(result.state);
      return;
    }
    setServerSyncError(result.message);
  }

  async function handleEnable() {
    const work = (async () => {
      setError(null);
      setServerSyncError(null);
      if (passphrase.length < 10) {
        setError("Use at least 10 characters for the vault passphrase.");
        return;
      }
      if (passphrase !== confirmPassphrase) {
        setError("Passphrases do not match.");
        return;
      }
      if (!ackLockout) {
        setError("Acknowledge that losing the passphrase loses encrypted notes.");
        return;
      }
      setBusy(true);
      try {
        await session.enableEncryption({ passphrase, acknowledgedLockout: true });
        if (user?.id) {
          await prepareAtRestForSettings(user.id);
        }
        if (!skipHostedPolicy) {
          const sync = await syncHostedEncryptionPolicy(true);
          if (!sync.ok) {
            setServerSyncError(sync.message);
            setError("Local encryption is on, but the hosted policy was not synced.");
            refresh();
            return;
          }
          setServerFlag(sync.state);
        }
        setPassphrase("");
        setConfirmPassphrase("");
        refresh();
      } catch (cause) {
        setError(cause instanceof Error ? cause.message : "Enable failed");
      } finally {
        setBusy(false);
      }
    })();
    // Assign before any await so click handlers can observe the promise sync.
    lastEnablePromise = work;
    await work;
  }

  function handleLock() {
    session.lock();
    refresh();
  }

  function handleExportWrap() {
    const record = session.getWrappedRecord();
    setExportedWrap(record ? JSON.stringify(record, null, 2) : null);
  }

  async function handleImportWrap() {
    setError(null);
    setServerSyncError(null);
    if (!importWrapJson.trim()) {
      setError("Paste a wrapped vault key JSON export to import.");
      return;
    }
    if (importPassphrase.length < 1) {
      setError("Enter the passphrase that unwraps this key.");
      return;
    }
    setBusy(true);
    try {
      await session.importWrappedKey({
        wrappedKeyJson: importWrapJson,
        passphrase: importPassphrase,
      });
      if (user?.id) {
        await prepareLocalVaultEncryptionAtRest(user.id);
      }
      if (!skipHostedPolicy) {
        const sync = await syncHostedEncryptionPolicy(true);
        if (!sync.ok) {
          setServerSyncError(sync.message);
          setError("Wrapped key imported locally, but the hosted policy was not synced.");
          refresh();
          return;
        }
        setServerFlag(sync.state);
      }
      setImportWrapJson("");
      setImportPassphrase("");
      refresh();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Import failed");
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2 text-lg">
          <Shield className="h-4 w-4" aria-hidden />
          Vault encryption
        </CardTitle>
        <CardDescription>
          Separate from your Nostr signing key. New writes are encrypted automatically once
          encryption is enabled. Existing plaintext note heads and historical revisions stay
          readable but remain unencrypted at rest until you run &quot;Encrypt existing notes &amp;
          history&quot; while unlocked (resumable; your passphrase never leaves this device).
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        {error ? (
          <p className="text-sm text-red-600" role="alert">
            {error}
          </p>
        ) : null}
        {outOfSync || serverSyncError ? (
          <div
            className="rounded-md border border-amber-500/40 bg-amber-500/10 p-3 text-sm text-amber-950 dark:text-amber-100"
            role="alert"
          >
            <p className="font-medium">Hosted policy not synced</p>
            <p className="mt-1 text-[13px] opacity-90">
              {serverSyncError ||
                "Local encryption is enabled but the server still allows plaintext agent writes."}
            </p>
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="mt-2"
              disabled={busy}
              onClick={() => void retryServerPolicySync()}
            >
              Retry server policy sync
            </Button>
          </div>
        ) : null}
        <p className="text-sm text-[var(--text-muted)]">
          Status:{" "}
          {enabled
            ? unlocked
              ? "Enabled — unlocked"
              : "Enabled — locked"
            : "Disabled (plaintext at rest)"}
          {serverFlag?.atRestEncryptionEnabled ? " · Hosted ciphertext required" : ""}
          {enabled && unencryptedCount != null && unencryptedCount > 0
            ? ` · ${unencryptedCount} plaintext item(s) at rest`
            : enabled && unencryptedCount === 0
              ? " · No plaintext notes detected at rest"
              : ""}
        </p>

        {!enabled ? (
          <div className="space-y-3">
            <label className="flex items-start gap-2 text-sm">
              <input
                type="checkbox"
                checked={ackLockout}
                onChange={(e) => setAckLockout(e.target.checked)}
              />
              <span>
                I understand there is no reset: losing this passphrase makes encrypted notes
                permanently unreadable. Nostr signing keys do not decrypt the vault by themselves.
              </span>
            </label>
            <Input
              type="password"
              placeholder="New vault passphrase"
              value={passphrase}
              onChange={(e) => setPassphrase(e.target.value)}
              autoComplete="new-password"
            />
            <Input
              type="password"
              placeholder="Confirm passphrase"
              value={confirmPassphrase}
              onChange={(e) => setConfirmPassphrase(e.target.value)}
              autoComplete="new-password"
            />
            <Button
              disabled={busy}
              onClick={() => void handleEnable()}
              data-testid="enable-vault-encryption"
            >
              Enable encryption
            </Button>
            <div className="rounded-md border p-3 space-y-2">
              <p className="text-sm font-medium">Import wrapped key (fresh device)</p>
              <p className="text-[13px] text-[var(--text-muted)]">
                Paste a wrapped vault key JSON exported from another device, then enter the same
                passphrase to unlock existing encrypted notes on this account.
              </p>
              <textarea
                className="w-full rounded-md border p-2 font-mono text-xs"
                rows={6}
                placeholder="{ &quot;version&quot;: 2, &quot;vaultId&quot;: &quot;…&quot;, … }"
                value={importWrapJson}
                onChange={(e) => setImportWrapJson(e.target.value)}
                spellCheck={false}
              />
              <Input
                type="password"
                placeholder="Passphrase for wrapped key"
                value={importPassphrase}
                onChange={(e) => setImportPassphrase(e.target.value)}
                autoComplete="current-password"
              />
              <Button
                type="button"
                variant="outline"
                disabled={busy}
                onClick={() => void handleImportWrap()}
              >
                Import wrapped key
              </Button>
            </div>
          </div>
        ) : (
          <div className="space-y-3">
            {!unlocked ? (
              <VaultUnlockPanel
                variant="settings"
                onUnlocked={() => {
                  refresh();
                  void refreshUnencryptedCount();
                }}
              />
            ) : (
              <>
                <div className="flex flex-wrap gap-2">
                  <Button
                    variant="outline"
                    onClick={handleLock}
                    data-testid="lock-vault-session"
                  >
                    Lock session
                  </Button>
                </div>
                <div className="rounded-md border p-3 space-y-2">
                  <p className="text-sm font-medium">Encrypt existing notes &amp; history</p>
                  <p className="text-[13px] text-[var(--text-muted)]">
                    Seals plaintext note bodies and revision markdown into vault envelopes with
                    compare-and-swap guards (local IndexedDB and hosted Postgres when enabled).
                    Safe to retry if interrupted.
                  </p>
                  {migrateProgress ? (
                    <p className="text-xs font-mono">
                      {migrateProgress.encrypted}/{migrateProgress.total} encrypted ·{" "}
                      {migrateProgress.skipped} skipped · {migrateProgress.errors} errors
                      {migrateProgress.local && migrateProgress.hosted ? (
                        <>
                          {" "}
                          · local {migrateProgress.local.encrypted}/{migrateProgress.local.total} ·
                          hosted {migrateProgress.hosted.encrypted}/{migrateProgress.hosted.total}
                        </>
                      ) : null}
                    </p>
                  ) : null}
                  <Button
                    type="button"
                    disabled={busy || !user?.id}
                    onClick={() => {
                      if (!user?.id) return;
                      setBusy(true);
                      setError(null);
                      void runEncryptExistingVaultAtRest(user.id, setMigrateProgress, {
                        hostedEncryptionEnabled: serverFlag?.atRestEncryptionEnabled === true,
                      })
                        .then(async () => {
                          await refreshUnencryptedCount();
                        })
                        .catch((cause) => {
                          setError(cause instanceof Error ? cause.message : "Migration failed");
                        })
                        .finally(() => setBusy(false));
                    }}
                  >
                    Encrypt existing notes &amp; history
                  </Button>
                </div>
                <div className="rounded-md border p-3 space-y-2" data-testid="v1-v2-migration-status">
                  <p className="text-sm font-medium">Envelope V1 → V2 upgrade</p>
                  <p className="text-[13px] text-[var(--text-muted)]">
                    Automatically resumes after unlock when leftover V1 note or revision envelopes
                    remain (local and hosted). Safe to retry; never marks complete while V1 or
                    integrity errors remain.
                  </p>
                  <p className="text-xs font-mono">
                    status: {v1v2Snapshot.phase}
                    {v1v2Snapshot.progress
                      ? ` · upgraded ${v1v2Snapshot.progress.upgraded} · remaining ${v1v2Snapshot.progress.remainingV1} · errors ${v1v2Snapshot.progress.errors}`
                      : null}
                    {v1v2Snapshot.error ? ` · ${v1v2Snapshot.error}` : null}
                    {v1v2Snapshot.skipReason ? ` · skip ${v1v2Snapshot.skipReason}` : null}
                  </p>
                  <Button
                    type="button"
                    variant="outline"
                    disabled={
                      busy ||
                      !user?.id ||
                      v1v2Snapshot.phase === "running" ||
                      v1v2Snapshot.phase === "checking"
                    }
                    onClick={() => {
                      if (!user?.id) return;
                      setBusy(true);
                      setError(null);
                      void resumeV1V2MigrationIfNeeded(user.id)
                        .catch((cause) => {
                          setError(
                            cause instanceof Error ? cause.message : "V1→V2 upgrade failed",
                          );
                        })
                        .finally(() => setBusy(false));
                    }}
                  >
                    Resume V1 → V2 upgrade
                  </Button>
                </div>
                {serverFlag?.atRestEncryptionEnabled ? (
                  <div className="rounded-md border border-amber-500/30 p-3 space-y-2">
                    <p className="text-sm font-medium">Hosted plaintext revision purge</p>
                    <p className="text-[13px] text-[var(--text-muted)]">
                      After local and hosted sealing completes, remove server-side revision rows that
                      still contain plaintext markdown (active head revisions are never deleted).
                      Zero-knowledge: the server never receives your vault key.
                    </p>
                    {unencryptedCount != null && unencryptedCount > 0 ? (
                      <p className="text-xs text-amber-600">
                        {unencryptedCount} plaintext blob(s) remain — finish sealing before purging.
                      </p>
                    ) : (
                      <p className="text-xs text-emerald-600">
                        No plaintext blobs detected locally or on hosted storage.
                      </p>
                    )}
                    <label className="flex items-start gap-2 text-sm">
                      <input
                        type="checkbox"
                        checked={purgeConfirm}
                        onChange={(e) => setPurgeConfirm(e.target.checked)}
                        disabled={unencryptedCount != null && unencryptedCount > 0}
                      />
                      <span>
                        All hosted note heads are sealed and I understand this permanently deletes
                        non-head plaintext revision snapshots on the server.
                      </span>
                    </label>
                    <Button
                      type="button"
                      variant="destructive"
                      size="sm"
                      disabled={
                        busy ||
                        !purgeConfirm ||
                        !user?.id ||
                        (unencryptedCount != null && unencryptedCount > 0)
                      }
                      onClick={() => {
                        if (!user?.id) return;
                        setBusy(true);
                        setError(null);
                        void purgeHostedPlaintextRevisions(user.id)
                          .then(() => refreshUnencryptedCount())
                          .catch((cause) => {
                            setError(cause instanceof Error ? cause.message : "Purge failed");
                          })
                          .finally(() => setBusy(false));
                      }}
                    >
                      Purge hosted plaintext revisions
                    </Button>
                  </div>
                ) : null}
              </>
            )}
            <Button variant="outline" onClick={handleExportWrap}>
              Export wrapped key JSON
            </Button>
            {exportedWrap ? (
              <textarea
                className="w-full rounded-md border p-2 font-mono text-xs"
                readOnly
                rows={8}
                value={exportedWrap}
              />
            ) : null}
          </div>
        )}
      </CardContent>
    </Card>
  );
}
