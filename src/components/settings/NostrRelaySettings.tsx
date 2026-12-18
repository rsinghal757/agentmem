"use client";

import { useCallback, useEffect, useState } from "react";
import { RadioTower } from "lucide-react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { resolveAccountLocalStorageDriver } from "@/lib/account/resolve-account-storage";
import { getActiveAccountUserId } from "@/lib/account/account-scope";
import { isAccountlessLocalGuestUserId } from "@/lib/account/local-guest-identity";
import {
  DEFAULT_RELAY_SETTINGS,
  readLocalRelaySettings,
  writeLocalRelaySettings,
  type RelaySettingsV1,
} from "@/lib/nostr/relay/relay-settings";
import { getNostrSigner } from "@/lib/nostr/signer";
import { getClientVaultStorage } from "@/lib/vault/client/local-storage";
import { readOfflineVaultUserId } from "@/lib/vault/client/offline-vault-user";
import { isRevisionCapableStorage } from "@/lib/vault/note-revision-engine";
import { RelaySyncStatusPanel } from "@/components/settings/RelaySyncStatusPanel";
import { runClientRelaySyncNow } from "@/lib/vault/client/relay-sync-lifecycle";

function resolveSettingsUserId(): string | null {
  return getActiveAccountUserId() ?? readOfflineVaultUserId();
}

export function NostrRelaySettings() {
  const [settings, setSettings] = useState<RelaySettingsV1>(() => {
    const driver = resolveAccountLocalStorageDriver();
    return driver ? readLocalRelaySettings(driver) : { ...DEFAULT_RELAY_SETTINGS };
  });
  const [relayDraft, setRelayDraft] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const persistLocal = useCallback((next: RelaySettingsV1) => {
    const driver = resolveAccountLocalStorageDriver();
    if (!driver) return;
    writeLocalRelaySettings(driver, next);
    setSettings(next);
  }, []);

  const syncFromHosted = useCallback(async () => {
    // Guests keep relay settings on-device only — never call hosted APIs.
    if (isAccountlessLocalGuestUserId(resolveSettingsUserId())) {
      return;
    }
    const response = await fetch("/api/identity/nostr/relays");
    if (!response.ok) return;
    const data = (await response.json()) as { syncEnabled: boolean; relayUrls: string[] };
    const merged: RelaySettingsV1 = {
      version: 1,
      syncEnabled: data.syncEnabled,
      relayUrls: data.relayUrls,
    };
    persistLocal(merged);
  }, [persistLocal]);

  useEffect(() => {
    void syncFromHosted();
  }, [syncFromHosted]);

  const save = async () => {
    setBusy(true);
    setError(null);
    setMessage(null);
    try {
      persistLocal(settings);
      if (isAccountlessLocalGuestUserId(resolveSettingsUserId())) {
        setMessage("Relay settings saved on this device.");
        return;
      }
      const response = await fetch("/api/identity/nostr/relays", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          syncEnabled: settings.syncEnabled,
          relayUrls: settings.relayUrls,
        }),
      });
      if (!response.ok) {
        throw new Error("hosted_save_failed");
      }
      setMessage("Relay settings saved.");
    } catch {
      setError("Could not save relay settings to your account (local copy kept).");
    } finally {
      setBusy(false);
    }
  };

  const addRelay = () => {
    const trimmed = relayDraft.trim();
    if (!trimmed) return;
    if (settings.relayUrls.includes(trimmed)) return;
    persistLocal({
      ...settings,
      relayUrls: [...settings.relayUrls, trimmed],
    });
    setRelayDraft("");
  };

  const flushNow = async () => {
    const signer = getNostrSigner();
    const userId = readOfflineVaultUserId();
    const storage = getClientVaultStorage();
    if (!signer || !userId || !isRevisionCapableStorage(storage)) {
      setError("Connect a Nostr signer and open your local vault first.");
      return;
    }
    setBusy(true);
    setError(null);
    setMessage(null);
    try {
      await runClientRelaySyncNow();
      setMessage("Sync cycle completed.");
    } catch (flushError) {
      setError(flushError instanceof Error ? flushError.message : "Flush failed");
    } finally {
      setBusy(false);
    }
  };

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2 text-lg">
          <RadioTower className="h-5 w-5" aria-hidden />
          Nostr relay sync
        </CardTitle>
        <CardDescription>
          Encrypted revision events (kind 78) publish to your relays when sync is enabled. Note
          bodies stay inside NIP-44 ciphertext.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <RelaySyncStatusPanel settings={settings} />
        <label className="flex items-center gap-2 text-sm">
          <input
            type="checkbox"
            checked={settings.syncEnabled}
            onChange={(event) =>
              persistLocal({ ...settings, syncEnabled: event.target.checked })
            }
          />
          Enable relay sync (opt-in)
        </label>
        <div className="flex gap-2">
          <Input
            placeholder="wss://relay.example.com"
            value={relayDraft}
            onChange={(event) => setRelayDraft(event.target.value)}
          />
          <Button type="button" variant="secondary" onClick={addRelay}>
            Add
          </Button>
        </div>
        <ul className="space-y-1 text-sm">
          {settings.relayUrls.map((url) => (
            <li key={url} className="flex items-center justify-between gap-2">
              <code className="truncate text-xs">{url}</code>
              <Button
                type="button"
                size="sm"
                variant="ghost"
                onClick={() =>
                  persistLocal({
                    ...settings,
                    relayUrls: settings.relayUrls.filter((entry) => entry !== url),
                  })
                }
              >
                Remove
              </Button>
            </li>
          ))}
        </ul>
        <div className="flex flex-wrap gap-2">
          <Button type="button" disabled={busy} onClick={() => void save()}>
            Save settings
          </Button>
          <Button type="button" variant="outline" disabled={busy} onClick={() => void flushNow()}>
            Sync now
          </Button>
        </div>
        {message ? (
          <p className="text-sm text-emerald-600" data-testid="sync-cycle-status">
            {message}
          </p>
        ) : null}
        {error ? <p className="text-sm text-destructive">{error}</p> : null}
      </CardContent>
    </Card>
  );
}