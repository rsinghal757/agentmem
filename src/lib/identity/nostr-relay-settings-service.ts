import { eq } from "drizzle-orm";
import { getDb } from "@/db";
import { userNostrRelaySettings } from "@/db/schema";
import {
  dedupeRelayUrls,
  normalizeRelayUrl,
  relaySettingsSchema,
  type RelaySettingsV1,
} from "@/lib/nostr/relay/relay-settings";

export type HostedRelaySettingsWire = {
  syncEnabled: boolean;
  relayUrls: string[];
};

export type NostrRelaySettingsStorage = {
  getSettings(userId: string): Promise<HostedRelaySettingsWire>;
  upsert(userId: string, settings: RelaySettingsV1): Promise<HostedRelaySettingsWire>;
};

function parseRelayUrlsJson(raw: string): string[] {
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return dedupeRelayUrls(parsed.filter((v) => typeof v === "string").map(normalizeRelayUrl));
  } catch {
    return [];
  }
}

export class DatabaseNostrRelaySettingsStorage implements NostrRelaySettingsStorage {
  async getSettings(userId: string): Promise<HostedRelaySettingsWire> {
    const db = await getDb();
    if (!db) return { syncEnabled: false, relayUrls: [] };
    const rows = await db
      .select()
      .from(userNostrRelaySettings)
      .where(eq(userNostrRelaySettings.userId, userId))
      .limit(1);
    const row = rows[0];
    if (!row) return { syncEnabled: false, relayUrls: [] };
    return {
      syncEnabled: row.syncEnabled,
      relayUrls: parseRelayUrlsJson(row.relayUrls),
    };
  }

  async upsert(userId: string, settings: RelaySettingsV1): Promise<HostedRelaySettingsWire> {
    const parsed = relaySettingsSchema.parse(settings);
    const db = await getDb();
    if (!db) throw new Error("database_unavailable");
    const relayUrls = JSON.stringify(parsed.relayUrls.map(normalizeRelayUrl));
    await db
      .insert(userNostrRelaySettings)
      .values({
        userId,
        relayUrls,
        syncEnabled: parsed.syncEnabled,
        updatedAt: new Date(),
      })
      .onConflictDoUpdate({
        target: userNostrRelaySettings.userId,
        set: {
          relayUrls,
          syncEnabled: parsed.syncEnabled,
          updatedAt: new Date(),
        },
      });
    return { syncEnabled: parsed.syncEnabled, relayUrls: parsed.relayUrls };
  }
}

export class MemoryNostrRelaySettingsStorage implements NostrRelaySettingsStorage {
  private readonly byUser = new Map<string, HostedRelaySettingsWire>();

  async getSettings(userId: string): Promise<HostedRelaySettingsWire> {
    return this.byUser.get(userId) ?? { syncEnabled: false, relayUrls: [] };
  }

  async upsert(userId: string, settings: RelaySettingsV1): Promise<HostedRelaySettingsWire> {
    const parsed = relaySettingsSchema.parse(settings);
    const wire = { syncEnabled: parsed.syncEnabled, relayUrls: parsed.relayUrls };
    this.byUser.set(userId, wire);
    return wire;
  }
}

let defaultStorage: NostrRelaySettingsStorage | null = null;

export function getNostrRelaySettingsStorage(): NostrRelaySettingsStorage {
  if (!defaultStorage) {
    defaultStorage = new DatabaseNostrRelaySettingsStorage();
  }
  return defaultStorage;
}

export function setNostrRelaySettingsStorage(next: NostrRelaySettingsStorage | null): void {
  defaultStorage = next;
}

export async function getHostedRelaySettings(userId: string): Promise<HostedRelaySettingsWire> {
  return getNostrRelaySettingsStorage().getSettings(userId);
}

export async function upsertHostedRelaySettings(
  userId: string,
  settings: RelaySettingsV1,
): Promise<HostedRelaySettingsWire> {
  return getNostrRelaySettingsStorage().upsert(userId, settings);
}