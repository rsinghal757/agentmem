"use client";

import { useCallback, useEffect, useState } from "react";
import { Shield } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { VaultUnlockPanel } from "@/components/vault/VaultUnlockPanel";
import { exportWrappedVaultKeyJson } from "@/lib/crypto/vault-key-storage";
import { useUser } from "@clerk/nextjs";
import { getVaultKeySession } from "@/lib/crypto/vault-session";
import { prepareLocalVaultEncryptionAtRest } from "@/lib/vault/client/encrypted-vault-at-rest";
import { useVaultSessionUnlocked } from "@/lib/vault/client/use-vault-session-unlocked";
import {
  fetchHostedEncryptionPolicy,
  hostedPolicyOutOfSync,
  syncHostedEncryptionPolicy,
  type HostedEncryptionPolicyState,
} from "@/lib/vault/client/hosted-encryption-policy";

export function VaultEncryptionSettings() {
  const { user } = useUser();
  const session = getVaultKeySession();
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

  const refresh = useCallback(() => {
    setEnabled(session.isEncryptionEnabled());
  }, [session]);

  const loadServerPolicy = useCallback(async () => {
    const result = await fetchHostedEncryptionPolicy();
    if (result.ok) {
      setServerFlag(result.state);
      setServerSyncError(null);
    } else if (session.isEncryptionEnabled()) {
      setServerSyncError(result.message);
    }
  }, [session]);

  useEffect(() => {
    refresh();
    void loadServerPolicy();
  }, [refresh, loadServerPolicy]);

  const outOfSync = hostedPolicyOutOfSync(enabled, serverFlag);

  async function retryServerPolicySync() {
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
        await prepareLocalVaultEncryptionAtRest(user.id);
      }
      const sync = await syncHostedEncryptionPolicy(true);
      if (!sync.ok) {
        setServerSyncError(sync.message);
        setError("Local encryption is on, but the hosted policy was not synced.");
        refresh();
        return;
      }
      setServerFlag(sync.state);
      setPassphrase("");
      setConfirmPassphrase("");
      refresh();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Enable failed");
    } finally {
      setBusy(false);
    }
  }

  function handleLock() {
    session.lock();
    refresh();
  }

  function handleExportWrap() {
    if (typeof globalThis.localStorage === "undefined") return;
    const json = exportWrappedVaultKeyJson(globalThis.localStorage);
    setExportedWrap(json);
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2 text-lg">
          <Shield className="h-4 w-4" aria-hidden />
          Vault encryption
        </CardTitle>
        <CardDescription>
          Separate from your Nostr signing key. Encrypted notes stay opaque on disk, IndexedDB, and
          hosted storage. Existing plaintext notes are untouched until you edit them while unlocked.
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
            <Button disabled={busy} onClick={() => void handleEnable()}>
              Enable encryption
            </Button>
          </div>
        ) : (
          <div className="space-y-3">
            {!unlocked ? (
              <VaultUnlockPanel variant="settings" onUnlocked={refresh} />
            ) : (
              <Button variant="outline" onClick={handleLock}>
                Lock session
              </Button>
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