"use client";

import { NoteDocument } from "@/components/vault/NoteDocument";
import { useVaultClient } from "@/hooks/useVaultClient";
import { buildNoteEditorInstanceKey } from "@/lib/vault/client/note-editor-key";

export function NoteDocumentPageClient({ path }: { path: string }) {
  const { vaultCacheKey } = useVaultClient();
  return (
    <NoteDocument
      key={buildNoteEditorInstanceKey(vaultCacheKey, path)}
      path={path}
    />
  );
}