import type { VaultStorage } from "@/types/vault";

export type ImportHostedResult = {
  imported: number;
  skipped: number;
};

/**
 * One-way copy of hosted vault markdown into local storage.
 * Never deletes or modifies server data.
 */
export async function importHostedVaultIntoLocal(
  userId: string,
  local: VaultStorage,
): Promise<ImportHostedResult> {
  const listResponse = await fetch("/api/vault/files?path=&recursive=true");
  if (!listResponse.ok) {
    const data = await listResponse.json().catch(() => ({}));
    throw new Error(
      (data as { error?: string }).error || "Could not list hosted vault files.",
    );
  }

  const listPayload = (await listResponse.json()) as { files?: string[] };
  const files = (listPayload.files || []).filter((p) => p.endsWith(".md"));

  let imported = 0;
  let skipped = 0;

  for (const path of files) {
    const readResponse = await fetch("/api/vault/files", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ path }),
    });

    if (!readResponse.ok) {
      skipped += 1;
      continue;
    }

    const readPayload = (await readResponse.json()) as { content?: string };
    if (!readPayload.content) {
      skipped += 1;
      continue;
    }

    await local.write(userId, path, readPayload.content);
    imported += 1;
  }

  return { imported, skipped };
}