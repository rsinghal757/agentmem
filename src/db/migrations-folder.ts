import path from "node:path";
import { fileURLToPath } from "node:url";

/** Absolute Drizzle migrations folder (stable regardless of process cwd). */
export function resolveMigrationsFolder(): string {
  return path.join(path.dirname(fileURLToPath(import.meta.url)), "migrations");
}