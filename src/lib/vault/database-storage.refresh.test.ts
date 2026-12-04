import { describe, expect, test } from "bun:test";
import { DatabaseVaultStorage } from "./database-storage";
import type { getDb } from "@/db";

type DrizzleDb = NonNullable<Awaited<ReturnType<typeof getDb>>>;

describe("DatabaseVaultStorage.refreshSearchDerivedFields", () => {
  test("derives search fields for empty markdown content", async () => {
    const updates: Array<Record<string, unknown>> = [];

    const db = {
      select: (fields: { path?: unknown; content?: unknown }) => {
        const isRead = fields && "content" in fields;
        return {
          from: () => ({
            where: () => {
              if (isRead) {
                return {
                  limit: async () => [{ content: "" }],
                };
              }
              return Promise.resolve([{ path: "empty.md" }]);
            },
          }),
        };
      },
      update: () => ({
        set: (values: Record<string, unknown>) => {
          updates.push(values);
          return {
            where: () => Promise.resolve(undefined),
          };
        },
      }),
    } as unknown as DrizzleDb;

    const storage = new DatabaseVaultStorage(async () => db);
    const count = await storage.refreshSearchDerivedFields("user-1");

    expect(count).toBe(1);
    expect(updates).toHaveLength(1);
    expect(updates[0]?.searchBody).not.toBeNull();
    expect(typeof updates[0]?.searchBody).toBe("string");
    expect(updates[0]?.wordCount).toBe(0);
  });
});