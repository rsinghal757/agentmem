import { z } from "zod";

export const RELAY_SETTINGS_STORAGE_KEY = "0xmem.nostr.relay-settings.v1";

const relayUrlSchema = z
  .string()
  .trim()
  .min(1)
  .refine(
    (value) => value.startsWith("ws://") || value.startsWith("wss://"),
    "relay_url_must_be_websocket",
  );

export const relaySettingsSchema = z.object({
  version: z.literal(1),
  syncEnabled: z.boolean(),
  relayUrls: z.array(relayUrlSchema).max(12),
});

export type RelaySettingsV1 = z.infer<typeof relaySettingsSchema>;

export const DEFAULT_RELAY_SETTINGS: RelaySettingsV1 = {
  version: 1,
  syncEnabled: false,
  relayUrls: [],
};

export function normalizeRelayUrl(url: string): string {
  const trimmed = url.trim();
  if (!trimmed) throw new Error("empty_relay_url");
  return trimmed.replace(/\/+$/, "");
}

export function parseRelaySettingsJson(raw: string | null): RelaySettingsV1 {
  if (!raw) return { ...DEFAULT_RELAY_SETTINGS };
  try {
    const parsed = relaySettingsSchema.parse(JSON.parse(raw));
    return {
      ...parsed,
      relayUrls: dedupeRelayUrls(parsed.relayUrls.map(normalizeRelayUrl)),
    };
  } catch {
    return { ...DEFAULT_RELAY_SETTINGS };
  }
}

export function dedupeRelayUrls(urls: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const url of urls) {
    const key = url.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(url);
  }
  return out;
}

export type RelaySettingsDriver = {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
};

export function readLocalRelaySettings(driver: RelaySettingsDriver): RelaySettingsV1 {
  return parseRelaySettingsJson(driver.getItem(RELAY_SETTINGS_STORAGE_KEY));
}

const relaySettingsListeners = new Set<(settings: RelaySettingsV1) => void>();

export function subscribeLocalRelaySettings(
  listener: (settings: RelaySettingsV1) => void,
): () => void {
  relaySettingsListeners.add(listener);
  return () => relaySettingsListeners.delete(listener);
}

function notifyRelaySettingsListeners(settings: RelaySettingsV1): void {
  for (const listener of relaySettingsListeners) {
    listener(settings);
  }
}

export function writeLocalRelaySettings(
  driver: RelaySettingsDriver,
  settings: RelaySettingsV1,
): void {
  const normalized = relaySettingsSchema.parse({
    ...settings,
    relayUrls: dedupeRelayUrls(settings.relayUrls.map(normalizeRelayUrl)),
  });
  driver.setItem(RELAY_SETTINGS_STORAGE_KEY, JSON.stringify(normalized));
  notifyRelaySettingsListeners(normalized);
}