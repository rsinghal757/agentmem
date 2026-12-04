import { and, eq, gt, isNull } from "drizzle-orm";
import { getDb } from "@/db";
import { nostrLinkChallenges } from "@/db/schema";
import type { NostrLinkChallengeRecord } from "@/lib/nostr/link-challenge";
import type { NostrLinkChallengeStore } from "./nostr-link-challenge-store";

type DbResolver = typeof getDb;

function rowToRecord(row: typeof nostrLinkChallenges.$inferSelect): NostrLinkChallengeRecord {
  return {
    nonce: row.nonce,
    clerkUserId: row.clerkUserId,
    issuedAtMs: row.issuedAt?.getTime() ?? 0,
    expiresAtMs: row.expiresAt.getTime(),
    consumedAtMs: row.consumedAt?.getTime() ?? null,
  };
}

export class DatabaseNostrLinkChallengeStore implements NostrLinkChallengeStore {
  constructor(private readonly resolveDb: DbResolver = getDb) {}

  private async requireDb() {
    const db = await this.resolveDb();
    if (!db) {
      throw new Error("database_unavailable");
    }
    return db;
  }

  async save(challenge: NostrLinkChallengeRecord): Promise<void> {
    const db = await this.requireDb();
    await db.insert(nostrLinkChallenges).values({
      nonce: challenge.nonce,
      clerkUserId: challenge.clerkUserId,
      issuedAt: new Date(challenge.issuedAtMs),
      expiresAt: new Date(challenge.expiresAtMs),
      consumedAt: challenge.consumedAtMs ? new Date(challenge.consumedAtMs) : null,
    });
  }

  async getByNonce(nonce: string): Promise<NostrLinkChallengeRecord | null> {
    const db = await this.resolveDb();
    if (!db) return null;
    const rows = await db
      .select()
      .from(nostrLinkChallenges)
      .where(eq(nostrLinkChallenges.nonce, nonce))
      .limit(1);
    const row = rows[0];
    return row ? rowToRecord(row) : null;
  }

  async consume(nonce: string, consumedAtMs: number): Promise<NostrLinkChallengeRecord | null> {
    const db = await this.requireDb();
    if (!db) return null;
    const now = new Date(consumedAtMs);
    const rows = await db
      .update(nostrLinkChallenges)
      .set({ consumedAt: now })
      .where(
        and(
          eq(nostrLinkChallenges.nonce, nonce),
          isNull(nostrLinkChallenges.consumedAt),
          gt(nostrLinkChallenges.expiresAt, now),
        ),
      )
      .returning();
    const row = rows[0];
    return row ? rowToRecord(row) : null;
  }
}