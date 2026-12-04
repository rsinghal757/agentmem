"use client";

import { useCallback, useEffect, useState } from "react";
import { Lock, Shield } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { exportWrappedVaultKeyJson } from "@/lib/crypto/vault-key-storage";
import { getVaultKeySession } from "@/lib/crypto/vault-session";

type ServerFlag = {
  atRestEncryptionEnabled: boolean;
};

export function VaultEncryptionSettings() {
  const session = getVaultKeySession();
  const [enabled, setEnabled] = useState(false);
  const [unlocked, setUnlocked] = useState(false);
  const [passphrase, setPassphrase] = useState("");
  const [confirmPassphrase, setConfirmPassphrase] = useState("");
  const [ackLockout, setAckLockout] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [serverFlag, setServerFlag] = useState<ServerFlag>({ atRestEncryptionEnabled: false });
  const [exportedWrap, setExportedWrap] = useState<string | null>(null);

  const refresh = useCallback(() => {
    setEnabled(session.isEncryptionEnabled());
    setUnlocked(session.isUnlocked());
  }, [session]);

  useEffect(() => {
    refresh();
    void (async () => {
      try {
        const response = await fetch("/api/vault/encryption");
        if (response.ok) {
          setServerFlag((await response.json()) as ServerFlag);
        }
      } catch {
        // offline / unsigned-in
      }
    })();
  }, [refresh]);

  async function syncServerFlag(on: boolean) {
    try {
      const response = await fetch("/api/vault/encryption", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ atRestEncryptionEnabled: on }),
      });
      if (response.ok) {
        setServerFlag({ atRestEncryptionEnabled: on });
      }
    } catch {
      setError("Could not update hosted ciphertext policy (signed in only).");
    }
  }

  async function handleEnable() {
    setError(null);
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
      await syncServerFlag(true);
      setPassphrase("");
      setConfirmPassphrase("");
      refresh();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Enable failed");
    } finally {
      setBusy(false);
    }
  }

  async function handleUnlock() {
    setBusy(true);
    setError(null);
    try {
      await session.unlock(passphrase);
      setPassphrase("");
      refresh();
    } catch {
      setError("Incorrect passphrase.");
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
        <p className="text-sm text-[var(--text-muted)]">
          Status:{" "}
          {enabled
            ? unlocked
              ? "Enabled — unlocked"
              : "Enabled — locked"
            : "Disabled (plaintext at rest)"}
          {serverFlag.atRestEncryptionEnabled ? " · Hosted ciphertext required" : ""}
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
              <>
                <Input
                  type="password"
                  placeholder="Vault passphrase"
                  value={passphrase}
                  onChange={(e) => setPassphrase(e.target.value)}
                  autoComplete="current-password"
                />
                <Button disabled={busy} onClick={() => void handleUnlock()}>
                  <Lock className="mr-2 h-4 w-4" />
                  Unlock
                </Button>
              </>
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