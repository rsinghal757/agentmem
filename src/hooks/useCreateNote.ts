"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { useVaultFiles } from "@/hooks/useVaultFiles";
import { useVaultClient } from "@/hooks/useVaultClient";
import { buildOfflineVaultHref } from "@/lib/vault/links";
import { VaultNoteAlreadyExistsError } from "@/lib/vault/errors";
import { normalizeVaultPath } from "@/lib/vault/paths";

export type CreateNoteCollision = {
  path: string;
};

/** Create a markdown note from a path and open it (atomic create-only). */
export function useCreateNote(options?: { offlineMode?: boolean }) {
  const router = useRouter();
  const { refresh } = useVaultFiles("", true);
  const { writeFile } = useVaultClient();
  const [isCreating, setIsCreating] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [collision, setCollision] = useState<CreateNoteCollision | null>(null);

  function normalizeCreatePath(rawPath: string): string | null {
    const trimmed = rawPath.trim();
    if (!trimmed) return null;
    const withExt = trimmed.endsWith(".md") ? trimmed : `${trimmed}.md`;
    return normalizeVaultPath(withExt);
  }

  function openExisting(path: string) {
    setCollision(null);
    setError(null);
    router.push(
      options?.offlineMode ? buildOfflineVaultHref(path) : `/vault/${path}`,
    );
  }

  function chooseAnotherName() {
    setCollision(null);
    setError(null);
  }

  async function create(rawPath: string) {
    if (isCreating) return false;

    const path = normalizeCreatePath(rawPath);
    if (!path) {
      setError("Give the note a name first.");
      setCollision(null);
      return false;
    }

    const title = path.split("/").pop()?.replace(/\.md$/, "") || "Untitled";

    setError(null);
    setCollision(null);
    setIsCreating(true);

    try {
      const data = await writeFile(path, `# ${title}\n\n`, { createOnly: true });
      await refresh();
      router.push(
        options?.offlineMode
          ? buildOfflineVaultHref(data.path)
          : `/vault/${data.path}`,
      );
      return true;
    } catch (caught) {
      if (caught instanceof VaultNoteAlreadyExistsError) {
        setCollision({ path: caught.path });
        setError(null);
        return false;
      }
      setError(caught instanceof Error ? caught.message : "Could not create that note.");
      return false;
    } finally {
      setIsCreating(false);
    }
  }

  return {
    create,
    isCreating,
    error,
    collision,
    openExisting,
    chooseAnotherName,
    clearError: () => {
      setError(null);
      setCollision(null);
    },
  };
}
