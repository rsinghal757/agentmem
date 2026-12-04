import { describe, expect, test } from "bun:test";
import { DatabaseVaultStorage } from "./database-storage";
import { VaultPersistenceUnavailableError } from "./errors";

describe("DatabaseVaultStorage persistence errors", () => {
  const noDb = async () => null;

  test("write throws when database is not configured", async () => {
    const storage = new DatabaseVaultStorage(noDb);
    await expect(
      storage.write("user", "note.md", "content"),
    ).rejects.toBeInstanceOf(VaultPersistenceUnavailableError);
  });

  test("delete throws when database is not configured", async () => {
    const storage = new DatabaseVaultStorage(noDb);
    await expect(storage.delete("user", "note.md")).rejects.toBeInstanceOf(
      VaultPersistenceUnavailableError,
    );
  });

  test("read throws when database is not configured", async () => {
    const storage = new DatabaseVaultStorage(noDb);
    await expect(storage.read("user", "note.md")).rejects.toBeInstanceOf(
      VaultPersistenceUnavailableError,
    );
  });

  test("list throws when database is not configured", async () => {
    const storage = new DatabaseVaultStorage(noDb);
    await expect(storage.list("user", "", true)).rejects.toBeInstanceOf(
      VaultPersistenceUnavailableError,
    );
  });
});