/**
 * Dev-only soft rollback of additive migrations (non-destructive downs).
 *
 * Usage: `bun run db:rollback:dev`
 *
 * Matches drizzle.__drizzle_migrations by journal `when` / created_at so
 * edited migration SQL (hash drift) still un-records correctly.
 */
import { getDb } from "@/db";
import {
  DEV_ADDITIVE_MIGRATION_TAGS,
  rollbackAdditiveDevMigrations,
} from "./migration-rollback";

async function main() {
  const db = await getDb();
  if (!db) {
    console.error("DATABASE_URL is not configured; cannot roll back migrations.");
    process.exit(1);
  }

  console.log(
    `Rolling back additive dev migrations (${DEV_ADDITIVE_MIGRATION_TAGS.length} tags)…`,
  );
  const { rolledBack, removedCounts } = await rollbackAdditiveDevMigrations(db, {
    requireJournalRemoval: false,
  });
  for (const tag of rolledBack) {
    console.log(`  - ${tag} (journal rows removed: ${removedCounts[tag] ?? 0})`);
  }
  console.log("Done. Re-apply with: bun run db:migrate");
  process.exit(0);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
