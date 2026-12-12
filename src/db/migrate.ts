import { getDb } from "./index";

const db = await getDb();
if (db) {
  console.log("Migrations completed");
  process.exit(0);
} else {
  console.error("Database not initialized");
  process.exit(1);
}
