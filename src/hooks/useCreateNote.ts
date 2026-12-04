"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { useVaultFiles } from "@/hooks/useVaultFiles";
import { useVaultClient } from "@/hooks/useVaultClient";
import { buildOfflineVaultHref } from "@/lib/vault/links";

/** Create a markdown note from a path and open it. */
export function useCreateNote(options?: { offlineMode?: boolean }) {
  const router = useRouter();
  const { refresh } = useVaultFiles("", true);
  const { writeFile } = useVaultClient();
  const [isCreating, setIsCreating] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function create(rawPath: string) {
    if (isCreating) return false;

    const trimmed = rawPath.trim();
    if (!trimmed) {
      setError("Give the note a name first.");
      return false;
    }

    const path = trimmed.endsWith(".md") ? trimmed : `${trimmed}.md`;
    const title = path.split("/").pop()?.replace(/\.md$/, "") || "Untitled";

    setError(null);
    setIsCreating(true);

    try {
      const data = await writeFile(path, `# ${title}\n\n`);
      await refresh();
      router.push(
        options?.offlineMode
          ? buildOfflineVaultHref(data.path)
          : `/vault/${data.path}`,
      );
      return true;
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Could not create that note.");
      return false;
    } finally {
      setIsCreating(false);
    }
  }

  return { create, isCreating, error, clearError: () => setError(null) };
}