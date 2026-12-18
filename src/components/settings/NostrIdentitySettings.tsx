"use client";

import { useCallback, useEffect, useState } from "react";
import { npubEncode } from "nostr-tools/nip19";
import { AlertTriangle, KeyRound, Link2, PlugZap, Unplug } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import {
  isAccountScopedStorageEventKey,
  resolveAccountLocalStorageDriver,
} from "@/lib/account/resolve-account-storage";
import { getActiveAccountUserId } from "@/lib/account/account-scope";
import { isAccountlessLocalGuestUserId } from "@/lib/account/local-guest-identity";
import { readOfflineVaultUserId } from "@/lib/vault/client/offline-vault-user";
import { Nip07NostrSigner } from "@/lib/nostr/signers/nip07-signer";
import { LocalKeyNostrSigner } from "@/lib/nostr/signers/local-key-signer";
import { Nip46NostrSigner } from "@/lib/nostr/signers/nip46-signer";
import { getNostrSigner, setNostrSigner } from "@/lib/nostr/signer";
import type { NostrSigner } from "@/types/nostr-signer";
import {
  LOCAL_NOSTR_KEY_STORAGE_KEY,
  parseImportedNsec,
} from "@/lib/nostr/local-key-storage";
import {
  STORED_KEY_CHANGED_IN_OTHER_TAB_MESSAGE,
  capturedStoredKeyConfirmationInvalid,
} from "@/lib/nostr/local-key-confirmation";
import { generateSecretKey } from "nostr-tools/pure";

type LinkStatus =
  | { linked: false }
  | { linked: true; pubkeyHex: string; linkedAt: string };

function truncateNpub(npub: string) {
  if (npub.length <= 20) return npub;
  return `${npub.slice(0, 12)}…${npub.slice(-8)}`;
}

export function NostrIdentitySettings() {
  const [activeSigner, setActiveSigner] = useState<NostrSigner | null>(null);
  const [npub, setNpub] = useState<string | null>(null);
  const [linkStatus, setLinkStatus] = useState<LinkStatus>({ linked: false });
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [importNsec, setImportNsec] = useState("");
  const [ackRisk, setAckRisk] = useState(false);
  const [bunkerUrl, setBunkerUrl] = useState("");
  const [nip07Available, setNip07Available] = useState(false);
  const [exportedNsecHint, setExportedNsecHint] = useState<string | null>(null);
  const [showForgetConfirm, setShowForgetConfirm] = useState(false);
  const [forgetTargetPubkeyHex, setForgetTargetPubkeyHex] = useState<string | null>(null);
  const [hasPersistedLocalKey, setHasPersistedLocalKey] = useState(false);
  const [pendingReplace, setPendingReplace] = useState<"generate" | "import" | null>(null);
  const [replaceTargetPubkeyHex, setReplaceTargetPubkeyHex] = useState<string | null>(null);
  const [backedUpCurrentKey, setBackedUpCurrentKey] = useState(false);

  const accountStorageDriver = useCallback(() => resolveAccountLocalStorageDriver(), []);

  const readStoredPubkeyHex = useCallback((): string | null => {
    const driver = accountStorageDriver();
    if (!driver) return null;
    return LocalKeyNostrSigner.readPersistedPubkeyHex(driver);
  }, [accountStorageDriver]);

  const refreshPersistedKeyState = useCallback(() => {
    const driver = accountStorageDriver();
    if (!driver) {
      setHasPersistedLocalKey(false);
      return;
    }
    setHasPersistedLocalKey(LocalKeyNostrSigner.hasPersistedKey(driver));
  }, [accountStorageDriver]);

  const isGuest = isAccountlessLocalGuestUserId(
    getActiveAccountUserId() ?? readOfflineVaultUserId(),
  );

  const refreshLinkStatus = useCallback(async () => {
    // Linking npub to a Clerk account requires hosted identity APIs.
    // Guests stay local-first — never call status/challenge/link/disconnect.
    if (isAccountlessLocalGuestUserId(
      getActiveAccountUserId() ?? readOfflineVaultUserId(),
    )) {
      setLinkStatus({ linked: false });
      return;
    }
    const response = await fetch("/api/identity/nostr/status");
    if (!response.ok) return;
    const data = (await response.json()) as LinkStatus;
    setLinkStatus(data);
  }, []);

  const syncActiveSigner = useCallback(async (signer: NostrSigner | null) => {
    setActiveSigner(signer);
    const owner =
      getActiveAccountUserId() ?? readOfflineVaultUserId() ?? undefined;
    setNostrSigner(signer, owner);
    if (!signer) {
      setNpub(null);
      return;
    }
    const pubkey = await signer.getPublicKey();
    setNpub(npubEncode(pubkey));
  }, []);

  useEffect(() => {
    setNip07Available(Nip07NostrSigner.isAvailable());
    void (async () => {
      let existing = getNostrSigner();
      if (existing?.kind === "local-key") {
        // The module-level signer outlives this component; storage may have changed meanwhile.
        const storedPubkey = readStoredPubkeyHex();
        const cachedPubkey = await existing.getPublicKey().catch(() => null);
        if (!storedPubkey || storedPubkey !== cachedPubkey) {
          await existing.disconnect();
          setNostrSigner(null);
          setError(STORED_KEY_CHANGED_IN_OTHER_TAB_MESSAGE);
          existing = null;
        }
      }
      if (existing) {
        await syncActiveSigner(existing);
        return;
      }
      const local = new LocalKeyNostrSigner();
      if (await local.loadFromStorage()) {
        await syncActiveSigner(local);
      }
    })();
    refreshPersistedKeyState();
    void refreshLinkStatus();
  }, [readStoredPubkeyHex, refreshLinkStatus, refreshPersistedKeyState, syncActiveSigner]);

  const invalidateDriftedStoredKeyConfirmations = useCallback(
    (storedPubkey: string | null) => {
      if (capturedStoredKeyConfirmationInvalid(forgetTargetPubkeyHex, storedPubkey)) {
        setShowForgetConfirm(false);
        setForgetTargetPubkeyHex(null);
        setExportedNsecHint(null);
        setError(
          `${STORED_KEY_CHANGED_IN_OTHER_TAB_MESSAGE} Open forget again for the current key.`,
        );
      }
      if (capturedStoredKeyConfirmationInvalid(replaceTargetPubkeyHex, storedPubkey)) {
        setPendingReplace(null);
        setReplaceTargetPubkeyHex(null);
        setBackedUpCurrentKey(false);
        setError(
          `${STORED_KEY_CHANGED_IN_OTHER_TAB_MESSAGE} Start replace again if you still need to change keys.`,
        );
      } else if (pendingReplace) {
        setBackedUpCurrentKey(false);
      }
    },
    [forgetTargetPubkeyHex, pendingReplace, replaceTargetPubkeyHex],
  );

  const resyncAfterExternalStorageChange = useCallback(async () => {
    refreshPersistedKeyState();
    const storedPubkey = readStoredPubkeyHex();
    invalidateDriftedStoredKeyConfirmations(storedPubkey);
    if (!storedPubkey) {
      setPendingReplace(null);
      setReplaceTargetPubkeyHex(null);
      setShowForgetConfirm(false);
      setForgetTargetPubkeyHex(null);
      if (activeSigner?.kind === "local-key") {
        await activeSigner.disconnect();
        await syncActiveSigner(null);
        setError((current) => current ?? STORED_KEY_CHANGED_IN_OTHER_TAB_MESSAGE);
      }
      return;
    }
    if (activeSigner?.kind === "local-key") {
      const memoryPubkey = await activeSigner.getPublicKey();
      if (memoryPubkey !== storedPubkey) {
        await activeSigner.disconnect();
        setError((current) => current ?? STORED_KEY_CHANGED_IN_OTHER_TAB_MESSAGE);
        const reloaded = new LocalKeyNostrSigner();
        if (await reloaded.loadFromStorage()) {
          await syncActiveSigner(reloaded);
        } else {
          await syncActiveSigner(null);
        }
      }
    }
  }, [
    activeSigner,
    invalidateDriftedStoredKeyConfirmations,
    readStoredPubkeyHex,
    refreshPersistedKeyState,
    syncActiveSigner,
  ]);

  function openForgetConfirm() {
    const pubkey = readStoredPubkeyHex();
    if (!pubkey) {
      setError("No stored local key to forget");
      return;
    }
    setForgetTargetPubkeyHex(pubkey);
    setShowForgetConfirm(true);
    setExportedNsecHint(null);
    setError(null);
  }

  function closeForgetConfirm() {
    setShowForgetConfirm(false);
    setForgetTargetPubkeyHex(null);
  }

  useEffect(() => {
    if (typeof globalThis.window === "undefined") return;
    const onStorage = (event: StorageEvent) => {
      if (!isAccountScopedStorageEventKey(event.key, LOCAL_NOSTR_KEY_STORAGE_KEY)) return;
      void resyncAfterExternalStorageChange();
    };
    // Storage events can be missed (e.g. throttled background tabs), so also re-check on return.
    const onFocus = () => void resyncAfterExternalStorageChange();
    const onVisibility = () => {
      if (globalThis.document?.visibilityState === "hidden") return;
      void resyncAfterExternalStorageChange();
    };
    globalThis.window.addEventListener("storage", onStorage);
    globalThis.window.addEventListener("focus", onFocus);
    globalThis.document?.addEventListener("visibilitychange", onVisibility);
    return () => {
      globalThis.window.removeEventListener("storage", onStorage);
      globalThis.window.removeEventListener("focus", onFocus);
      globalThis.document?.removeEventListener("visibilitychange", onVisibility);
    };
  }, [resyncAfterExternalStorageChange]);

  function openReplaceStep(kind: "generate" | "import") {
    const pubkey = readStoredPubkeyHex();
    if (!pubkey) {
      setHasPersistedLocalKey(false);
      setError("No stored local key found — refresh and try again.");
      return;
    }
    setReplaceTargetPubkeyHex(pubkey);
    setPendingReplace(kind);
    setBackedUpCurrentKey(false);
    setError(null);
  }

  async function connectNip07() {
    setError(null);
    setBusy("nip07");
    try {
      const signer = new Nip07NostrSigner();
      await signer.getPublicKey();
      await syncActiveSigner(signer);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Failed to connect extension");
    } finally {
      setBusy(null);
    }
  }

  async function copyPersistedLocalNsec(): Promise<boolean> {
    const driver = accountStorageDriver();
    if (!driver) {
      setError("Browser storage is not available");
      return false;
    }
    const nsec = await LocalKeyNostrSigner.exportPersistedNsec(driver);
    if (!nsec) {
      setError("No stored local key to export");
      return false;
    }
    try {
      await navigator.clipboard.writeText(nsec);
      setExportedNsecHint("Current nsec copied to clipboard — store it somewhere safe.");
    } catch {
      setExportedNsecHint("Copy this nsec manually and store it somewhere safe.");
      setError(nsec);
    }
    return true;
  }

  async function connectLocalGenerated() {
    if (!ackRisk) {
      setError("Acknowledge key-loss risk before storing a local key");
      return;
    }
    const storedPubkeyNow = readStoredPubkeyHex();
    if (storedPubkeyNow && !hasPersistedLocalKey) {
      setHasPersistedLocalKey(true);
    }
    const replacingStoredKey = storedPubkeyNow != null;
    if (replacingStoredKey) {
      if (pendingReplace !== "generate") {
        openReplaceStep("generate");
        return;
      }
      if (!backedUpCurrentKey) {
        setError("Confirm you have backed up your current key before replacing it");
        return;
      }
      if (!replaceTargetPubkeyHex) {
        setError("Replace confirmation expired — start again.");
        setPendingReplace(null);
        return;
      }
    }
    setError(null);
    setBusy("local-generate");
    try {
      const signer = await LocalKeyNostrSigner.createPersisted(generateSecretKey(), {
        acknowledgedRisk: true,
        replaceExisting: replacingStoredKey,
        expectedExistingPubkey: replaceTargetPubkeyHex ?? undefined,
      });
      await syncActiveSigner(signer);
      setAckRisk(false);
      setBackedUpCurrentKey(false);
      setPendingReplace(null);
      setReplaceTargetPubkeyHex(null);
      refreshPersistedKeyState();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Failed to create local key");
    } finally {
      setBusy(null);
    }
  }

  async function connectLocalImport() {
    if (!ackRisk) {
      setError("Acknowledge key-loss risk before storing a local key");
      return;
    }
    const storedPubkeyNow = readStoredPubkeyHex();
    if (storedPubkeyNow && !hasPersistedLocalKey) {
      setHasPersistedLocalKey(true);
    }
    const replacingStoredKey = storedPubkeyNow != null;
    if (replacingStoredKey) {
      if (pendingReplace !== "import") {
        openReplaceStep("import");
        return;
      }
      if (!backedUpCurrentKey) {
        setError("Confirm you have backed up your current key before replacing it");
        return;
      }
      if (!replaceTargetPubkeyHex) {
        setError("Replace confirmation expired — start again.");
        setPendingReplace(null);
        return;
      }
    }
    setError(null);
    setBusy("local-import");
    try {
      const secret = parseImportedNsec(importNsec);
      const signer = await LocalKeyNostrSigner.createPersisted(secret, {
        acknowledgedRisk: true,
        replaceExisting: replacingStoredKey,
        expectedExistingPubkey: replaceTargetPubkeyHex ?? undefined,
      });
      await syncActiveSigner(signer);
      setImportNsec("");
      setAckRisk(false);
      setBackedUpCurrentKey(false);
      setPendingReplace(null);
      setReplaceTargetPubkeyHex(null);
      refreshPersistedKeyState();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Invalid nsec");
    } finally {
      setBusy(null);
    }
  }

  async function connectNip46() {
    if (!bunkerUrl.trim()) {
      setError("Enter a bunker URL");
      return;
    }
    setError(null);
    setBusy("nip46");
    try {
      const signer = await Nip46NostrSigner.connect(bunkerUrl, {
        onauth: (url) => {
          window.open(url, "_blank", "noopener,noreferrer");
        },
      });
      await syncActiveSigner(signer);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Bunker connection failed");
    } finally {
      setBusy(null);
    }
  }

  async function disconnectSigner() {
    setError(null);
    setBusy("disconnect");
    try {
      closeForgetConfirm();
      await activeSigner?.disconnect();
      await syncActiveSigner(null);
    } finally {
      setBusy(null);
    }
  }

  async function exportLocalNsec() {
    if (!activeSigner || activeSigner.kind !== "local-key") return;
    const localSigner = activeSigner as LocalKeyNostrSigner;
    const driver = accountStorageDriver();
    const nsec =
      driver && LocalKeyNostrSigner.hasPersistedKey(driver)
        ? await LocalKeyNostrSigner.exportPersistedNsec(driver)
        : localSigner.exportSecretNsec();
    if (!nsec) {
      setError("No local key loaded to export");
      return;
    }
    try {
      await navigator.clipboard.writeText(nsec);
      setExportedNsecHint("nsec copied to clipboard — store it somewhere safe.");
    } catch {
      setExportedNsecHint("Copy this nsec manually and store it somewhere safe.");
      setError(nsec);
    }
  }

  async function forgetLocalKey() {
    if (!activeSigner || activeSigner.kind !== "local-key") return;
    const localSigner = activeSigner as LocalKeyNostrSigner;
    setError(null);
    setBusy("forget");
    try {
      if (!forgetTargetPubkeyHex) {
        closeForgetConfirm();
        setError("Forget confirmation expired — open again.");
        return;
      }
      await localSigner.forgetStoredKey({ expectedExistingPubkey: forgetTargetPubkeyHex });
      closeForgetConfirm();
      setPendingReplace(null);
      setReplaceTargetPubkeyHex(null);
      setBackedUpCurrentKey(false);
      await syncActiveSigner(null);
      refreshPersistedKeyState();
    } catch (cause) {
      if (cause instanceof Error && cause.message.includes("local_key_storage_changed")) {
        closeForgetConfirm();
      }
      setError(cause instanceof Error ? cause.message : "Failed to forget local key");
    } finally {
      setBusy(null);
    }
  }

  async function linkToClerkAccount() {
    if (isAccountlessLocalGuestUserId(
      getActiveAccountUserId() ?? readOfflineVaultUserId(),
    )) {
      setError(
        "Sign in with a hosted account to link your npub. Guest mode keeps Nostr keys on this device only.",
      );
      return;
    }
    if (!activeSigner) {
      setError("Connect a signer first");
      return;
    }
    setError(null);
    setBusy("link");
    try {
      const challengeResponse = await fetch("/api/identity/nostr/challenge", {
        method: "POST",
      });
      if (!challengeResponse.ok) {
        throw new Error("Could not start link challenge");
      }
      const challenge = (await challengeResponse.json()) as {
        eventTemplate: Parameters<typeof activeSigner.signEvent>[0];
      };
      const signed = await activeSigner.signEvent(challenge.eventTemplate);
      const linkResponse = await fetch("/api/identity/nostr/link", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ event: signed }),
      });
      if (!linkResponse.ok) {
        const payload = (await linkResponse.json()) as { error?: string };
        throw new Error(payload.error ?? "Link failed");
      }
      await refreshLinkStatus();
    } catch (cause) {
      if (cause instanceof Error && cause.message.includes("local_key_storage_changed")) {
        setError(STORED_KEY_CHANGED_IN_OTHER_TAB_MESSAGE);
        await resyncAfterExternalStorageChange();
      } else {
        setError(cause instanceof Error ? cause.message : "Link failed");
      }
    } finally {
      setBusy(null);
    }
  }

  async function unlinkClerkAccount() {
    if (isAccountlessLocalGuestUserId(
      getActiveAccountUserId() ?? readOfflineVaultUserId(),
    )) {
      setError(
        "Sign in with a hosted account to manage npub linking. Guest mode keeps Nostr keys on this device only.",
      );
      return;
    }
    setError(null);
    setBusy("unlink");
    try {
      await fetch("/api/identity/nostr/disconnect", { method: "POST" });
      await refreshLinkStatus();
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="space-y-6">
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2 text-lg">
            <KeyRound className="h-5 w-5" strokeWidth={1.5} />
            Nostr signer
          </CardTitle>
          <CardDescription>
            Your signing key stays on this device or in your extension. It is never uploaded to
            0xMem servers.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          {npub ? (
            <div className="rounded-lg border border-border bg-[var(--surface-muted)] px-3 py-2 text-[13px]">
              <p className="text-[var(--text-faint)]">Connected npub</p>
              <p className="mt-1 font-mono text-[12px] text-[var(--text-strong)]">{truncateNpub(npub)}</p>
              <p className="mt-1 font-mono text-[11px] text-[var(--text-faint)] break-all">{npub}</p>
            </div>
          ) : (
            <p className="text-[13px] text-[var(--text-muted)]">No signer connected.</p>
          )}

          <div className="flex flex-wrap gap-2">
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={!nip07Available || busy != null}
              onClick={() => void connectNip07()}
            >
              <PlugZap className="mr-1.5 h-4 w-4" />
              {busy === "nip07" ? "Connecting…" : "NIP-07 extension"}
            </Button>
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={busy != null}
              onClick={() => void connectNip46()}
            >
              {busy === "nip46" ? "Connecting…" : "NIP-46 bunker"}
            </Button>
            {npub ? (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                disabled={busy != null}
                onClick={() => void disconnectSigner()}
              >
                <Unplug className="mr-1.5 h-4 w-4" />
                Disconnect signer
              </Button>
            ) : null}
          </div>

          {activeSigner?.kind === "local-key" ? (
            <div className="space-y-2 rounded-lg border border-border bg-[var(--surface-muted)] p-3 text-[12px]">
              <p className="text-[var(--text-muted)]">
                Disconnect ends this session only. To remove the key from this browser, export your
                nsec first, then use forget key.
              </p>
              <div className="flex flex-wrap gap-2">
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={busy != null}
                  onClick={() => void exportLocalNsec()}
                >
                  Copy nsec backup
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="destructive"
                  disabled={busy != null}
                  onClick={() => openForgetConfirm()}
                >
                  Forget local key…
                </Button>
              </div>
              {exportedNsecHint ? (
                <p className="text-[var(--text-muted)]">{exportedNsecHint}</p>
              ) : null}
              {showForgetConfirm && forgetTargetPubkeyHex ? (
                <div className="space-y-2 rounded-md border border-destructive/40 bg-destructive/5 p-3">
                  <p className="text-[var(--text-strong)]">
                    This permanently deletes the private key from this browser. Export your nsec
                    before continuing — you cannot recover this npub afterwards.
                  </p>
                  <div className="flex flex-wrap gap-2">
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      onClick={() => void exportLocalNsec()}
                    >
                      Export nsec first
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      variant="destructive"
                      disabled={busy != null || !forgetTargetPubkeyHex}
                      onClick={() => void forgetLocalKey()}
                    >
                      {busy === "forget" ? "Forgetting…" : "Yes, forget key"}
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      onClick={() => closeForgetConfirm()}
                    >
                      Cancel
                    </Button>
                  </div>
                </div>
              ) : null}
            </div>
          ) : null}

          <div className="space-y-2 rounded-lg border border-dashed border-amber-300/80 bg-amber-50/50 p-3 dark:border-amber-900/60 dark:bg-amber-950/20">
            <p className="text-[13px] font-medium text-[var(--text-strong)]">Local key (advanced)</p>
            <p className="text-[12px] leading-relaxed text-amber-950 dark:text-amber-100">
              <strong>Wrapped local storage:</strong> your nsec is encrypted in this browser (vault key or a
              device-only key in IndexedDB) — never as raw hex in localStorage. Malicious scripts on this
              origin could still abuse an unlocked session; export your nsec as backup and prefer NIP-07 or
              a bunker when you can.
            </p>
            <label className="flex items-start gap-2 text-[12px] text-[var(--text-muted)]">
              <input
                type="checkbox"
                className="mt-0.5"
                checked={ackRisk}
                onChange={(event) => setAckRisk(event.target.checked)}
              />
              <span>
                I understand anyone with this browser profile can sign as me, and losing this device
                without a backup means losing this identity.
              </span>
            </label>
            {pendingReplace ? (
              <div className="space-y-2 rounded-md border border-destructive/40 bg-destructive/5 p-3">
                <p className="text-[13px] font-medium text-[var(--text-strong)]">
                  Replace stored local key
                </p>
                <p className="text-[12px] text-[var(--text-muted)]">
                  {pendingReplace === "generate"
                    ? "Generating a new key will overwrite the key saved in this browser."
                    : "Importing will overwrite the key saved in this browser."}{" "}
                  Export your current nsec first — the old npub cannot be recovered afterwards.
                </p>
                <div className="flex flex-wrap gap-2">
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled={busy != null}
                    onClick={() => void copyPersistedLocalNsec()}
                  >
                    Copy current nsec
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    onClick={() => {
                      setPendingReplace(null);
                      setReplaceTargetPubkeyHex(null);
                      setBackedUpCurrentKey(false);
                      setError(null);
                    }}
                  >
                    Cancel
                  </Button>
                </div>
                <label className="flex items-start gap-2 text-[12px] text-[var(--text-muted)]">
                  <input
                    type="checkbox"
                    className="mt-0.5"
                    checked={backedUpCurrentKey}
                    onChange={(event) => setBackedUpCurrentKey(event.target.checked)}
                  />
                  <span>I have backed up my current key</span>
                </label>
                <Button
                  type="button"
                  size="sm"
                  variant="destructive"
                  disabled={
                    busy != null ||
                    !backedUpCurrentKey ||
                    !replaceTargetPubkeyHex ||
                    (pendingReplace === "import" && !importNsec.trim())
                  }
                  onClick={() =>
                    void (pendingReplace === "generate"
                      ? connectLocalGenerated()
                      : connectLocalImport())
                  }
                >
                  {busy === "local-generate" || busy === "local-import"
                    ? "Replacing…"
                    : pendingReplace === "generate"
                      ? "Replace and generate new key"
                      : "Replace and import"}
                </Button>
              </div>
            ) : null}
            <div className="flex flex-wrap gap-2">
              <Button
                type="button"
                size="sm"
                variant="secondary"
                disabled={busy != null || pendingReplace != null}
                onClick={() => void connectLocalGenerated()}
              >
                {busy === "local-generate" && !pendingReplace
                  ? "Creating…"
                  : hasPersistedLocalKey
                    ? "Generate new local key…"
                    : "Generate local key"}
              </Button>
            </div>
            <Input
              value={importNsec}
              onChange={(event) => setImportNsec(event.target.value)}
              placeholder="nsec1… or hex private key"
              className="font-mono text-[12px]"
            />
            <Button
              type="button"
              size="sm"
              variant="secondary"
              disabled={busy != null || !importNsec.trim() || pendingReplace === "generate"}
              onClick={() => void connectLocalImport()}
            >
              {busy === "local-import" && !pendingReplace
                ? "Importing…"
                : hasPersistedLocalKey
                  ? "Import and replace…"
                  : "Import nsec"}
            </Button>
          </div>

          <Input
            value={bunkerUrl}
            onChange={(event) => setBunkerUrl(event.target.value)}
            placeholder="bunker://… or name@domain.com"
            className="font-mono text-[12px]"
          />

          <LocalKeyRiskNote />
          {error ? <p className="text-[13px] text-red-600">{error}</p> : null}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2 text-lg">
            <Link2 className="h-5 w-5" strokeWidth={1.5} />
            Link to Clerk account (optional)
          </CardTitle>
          <CardDescription>
            Hosted login stays your default. Linking lets sync features associate your npub with this
            account using a signed, expiring challenge.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-3">
          {isGuest ? (
            <p
              className="text-[13px] text-[var(--text-muted)]"
              data-testid="nostr-link-guest-disabled"
            >
              Sign in with a hosted Clerk account to link your npub. Guest mode keeps Nostr keys on
              this device only — account linking is not available without hosted auth.
            </p>
          ) : linkStatus.linked ? (
            <p className="text-[13px] text-[var(--text-muted)]">
              Linked npub:{" "}
              <span className="font-mono text-[12px]">
                {truncateNpub(npubEncode(linkStatus.pubkeyHex))}
              </span>
            </p>
          ) : (
            <p className="text-[13px] text-[var(--text-muted)]">No npub linked to this Clerk user.</p>
          )}
          {!isGuest ? (
            <div className="flex flex-wrap gap-2">
              <Button
                type="button"
                size="sm"
                disabled={busy != null || !activeSigner}
                onClick={() => void linkToClerkAccount()}
              >
                {busy === "link" ? "Signing…" : "Sign link challenge"}
              </Button>
              {linkStatus.linked ? (
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  disabled={busy != null}
                  onClick={() => void unlinkClerkAccount()}
                >
                  Unlink npub
                </Button>
              ) : null}
            </div>
          ) : null}
        </CardContent>
      </Card>
    </div>
  );
}

function LocalKeyRiskNote() {
  return (
    <div className="flex gap-2 rounded-md border border-amber-200/80 bg-amber-50/80 px-3 py-2 text-[12px] text-amber-950 dark:border-amber-900/50 dark:bg-amber-950/30 dark:text-amber-100">
      <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" strokeWidth={1.5} />
      <p>
        Local keys are never sent to 0xMem servers, but they are stored in plaintext in this browser
        until PR 08 adds wrapping. Clear site data or lose this device without an exported nsec and
        you cannot recover this npub.
      </p>
    </div>
  );
}