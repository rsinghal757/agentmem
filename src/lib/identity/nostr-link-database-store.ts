import { eq } from "drizzle-orm";
import { getDb } from "@/db";
import { nostrIdentityLinks } from "@/db/schema";
import type {
  NostrIdentityLink,
  NostrIdentityLinkStore,
} from "@/types/nostr-identity-link";

type DbResolver = typeof getDb;

export class DatabaseNostrIdentityLinkStore implements NostrIdentityLinkStore {
  constructor(private readonly resolveDb: DbResolver = getDb) {}

  private async requireDb() {
    const db = await this.resolveDb();
    if (!db) {
      throw new Error("database_unavailable");
    }
    return db;
  }

  async saveLink(clerkUserId: string, pubkeyHex: string): Promise<NostrIdentityLink> {
    const db = await this.requireDb();
    const normalized = pubkeyHex.toLowerCase();
    const conflict = await db
      .select()
      .from(nostrIdentityLinks)
      .where(eq(nostrIdentityLinks.pubkeyHex, normalized))
      .limit(1);
    if (conflict[0] && conflict[0].clerkUserId !== clerkUserId) {
      throw new Error("pubkey_already_linked");
    }

    const linkedAt = new Date();
    await db
      .insert(nostrIdentityLinks)
      .values({
        clerkUserId,
        pubkeyHex: normalized,
        linkedAt,
      })
      .onConflictDoUpdate({
        target: nostrIdentityLinks.clerkUserId,
        set: { pubkeyHex: normalized, linkedAt },
      });

    return { clerkUserId, pubkeyHex: normalized, linkedAt };
  }

  async getLinkForClerkUser(clerkUserId: string): Promise<NostrIdentityLink | null> {
    const db = await this.resolveDb();
    if (!db) return null;
    const rows = await db
      .select()
      .from(nostrIdentityLinks)
      .where(eq(nostrIdentityLinks.clerkUserId, clerkUserId))
      .limit(1);
    const row = rows[0];
    if (!row) return null;
    return {
      clerkUserId: row.clerkUserId,
      pubkeyHex: row.pubkeyHex,
      linkedAt: row.linkedAt ?? new Date(),
    };
  }

  async getLinkForPubkey(pubkeyHex: string): Promise<NostrIdentityLink | null> {
    const db = await this.resolveDb();
    if (!db) return null;
    const rows = await db
      .select()
      .from(nostrIdentityLinks)
      .where(eq(nostrIdentityLinks.pubkeyHex, pubkeyHex.toLowerCase()))
      .limit(1);
    const row = rows[0];
    if (!row) return null;
    return {
      clerkUserId: row.clerkUserId,
      pubkeyHex: row.pubkeyHex,
      linkedAt: row.linkedAt ?? new Date(),
    };
  }

  async deleteLinkForClerkUser(clerkUserId: string): Promise<void> {
    const db = await this.resolveDb();
    if (!db) return;
    await db.delete(nostrIdentityLinks).where(eq(nostrIdentityLinks.clerkUserId, clerkUserId));
  }
}