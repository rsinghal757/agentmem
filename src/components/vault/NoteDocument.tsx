"use client";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Clock, FileQuestion, Link2, Pencil, Tag } from "lucide-react";
import { useVaultFile, useVaultFiles } from "@/hooks/useVaultFiles";
import { useVaultBacklinks } from "@/hooks/useVaultBacklinks";
import { useVaultClient } from "@/hooks/useVaultClient";
import { setVaultEditGuard, type VaultEditGuard } from "@/lib/vault/client/vault-edit-guard";
import type { VaultPersistenceMode } from "@/lib/vault/client/mode";
import { MarkdownContent } from "@/components/shared/MarkdownContent";
import {
  EditorRibbon,
  type RibbonCommand,
} from "@/components/vault/EditorRibbon";
import {
  buildVaultHref,
  markdownWithWikiLinks,
  resolveVaultLinkTarget,
  type VaultNoteHrefBuilder,
} from "@/lib/vault/links";
import {
  htmlToMarkdown,
  parseMarkdownForEditor,
  type WrapMemory,
  serializeNoteContent,
  splitNoteContent,
} from "@/lib/vault/markdown-html";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";
import { ConflictResolutionPanel } from "@/components/settings/ConflictResolutionPanel";
import { getClientVaultStorage } from "@/lib/vault/client/local-storage";
import { isRevisionCapableStorage } from "@/lib/vault/note-revision-engine";
import { useVaultMode } from "@/lib/vault/client/vault-mode-context";

interface NoteDocumentProps {
  path: string;
  hrefForNote?: VaultNoteHrefBuilder;
  homeHref?: string;
}

const VISUAL_BLOCK_TAGS: Partial<Record<RibbonCommand, string>> = {
  body: "p",
  h1: "h1",
  h2: "h2",
  h3: "h3",
  quote: "blockquote",
  codeblock: "pre",
};

type BoundWriteFile = (
  path: string,
  content: string,
  options?: { expectedRevisionId?: string | null },
) => Promise<{ success: true; path: string }>;

type EditSession = {
  vaultCacheKey: string;
  mode: VaultPersistenceMode;
  path: string;
  frontmatterBlock: string;
  writeFile: BoundWriteFile;
  initialBody: string;
  expectedRevisionId: string | null;
};

export function NoteDocument({
  path,
  hrefForNote = buildVaultHref,
  homeHref = "/",
}: NoteDocumentProps) {
  const {
    content,
    frontmatter,
    wikilinks,
    wordCount,
    currentRevisionId,
    noteId: loadedNoteId,
    isLoading,
    error,
    refresh,
  } = useVaultFile(path);
  const { files, refresh: refreshFiles } = useVaultFiles("", true);
  const { backlinks, isLoading: backlinksLoading } = useVaultBacklinks(path);
  const { mode, vaultCacheKey, writeFile } = useVaultClient();
  const { userId } = useVaultMode();
  const [stableNoteId, setStableNoteId] = useState<string | null>(null);

  const [editingPath, setEditingPath] = useState<string | null>(null);
  const [visualHtml, setVisualHtml] = useState("");
  const [isSaving, setIsSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);

  const visualRef = useRef<HTMLDivElement>(null);
  const editSessionRef = useRef<EditSession | null>(null);
  // How the file on disk wrapped each block, so an untouched paragraph is
  // written back byte for byte instead of reflowed onto one line.
  const wrapMemoryRef = useRef<WrapMemory>(new Map());

  const { frontmatterBlock, body } = useMemo(
    () => splitNoteContent(content || ""),
    [content],
  );
  const wikiLinkedBody = useMemo(
    () => markdownWithWikiLinks(body, files, hrefForNote),
    [body, files, hrefForNote],
  );
  const isEditing = editingPath === path;

  const toVisualHtml = useCallback((markdown: string) => {
    const { html, wrapMemory } = parseMarkdownForEditor(markdown);
    wrapMemoryRef.current = wrapMemory;
    return html;
  }, []);

  const toMarkdown = useCallback(
    (fallbackHtml: string) =>
      htmlToMarkdown(visualRef.current?.innerHTML || fallbackHtml, wrapMemoryRef.current),
    [],
  );

  useEffect(() => {
    if (!isEditing || !visualRef.current) return;
    if (visualRef.current.innerHTML !== visualHtml) {
      visualRef.current.innerHTML = visualHtml;
    }
  }, [isEditing, visualHtml]);

  const applyVisualCommand = useCallback((command: RibbonCommand) => {
    const editor = visualRef.current;
    if (!editor) return;
    editor.focus();

    const run = (name: string, value?: string) => {
      document.execCommand(name, false, value);
      setVisualHtml(editor.innerHTML);
    };

    if (command === "undo" || command === "redo") return run(command);
    if (command === "bold") return run("bold");
    if (command === "italic") return run("italic");
    if (command === "strike") return run("strikeThrough");
    if (command === "bullet") return run("insertUnorderedList");
    if (command === "ordered") return run("insertOrderedList");
    if (command === "divider") return run("insertHorizontalRule");

    if (command === "code") {
      const selection = window.getSelection()?.toString() || "code";
      return run("insertHTML", `<code>${selection}</code>`);
    }

    if (command === "link") {
      const href = window.prompt("Link to", "https://");
      if (!href) return;
      return run("createLink", href);
    }

    const tag = VISUAL_BLOCK_TAGS[command];
    if (tag) return run("formatBlock", `<${tag}>`);
  }, []);

  function handleCommand(command: RibbonCommand) {
    applyVisualCommand(command);
  }

  const hasUnsavedEdits = useCallback(() => {
    if (!editSessionRef.current) return false;
    const nextBody = toMarkdown(visualHtml);
    return nextBody !== editSessionRef.current.initialBody;
  }, [toMarkdown, visualHtml]);

  const saveToBoundVault = useCallback(async () => {
    const session = editSessionRef.current;
    if (!session) return true;

    setIsSaving(true);
    setSaveError(null);

    try {
      const nextBody = toMarkdown(visualHtml);
      await session.writeFile(
        session.path,
        serializeNoteContent(session.frontmatterBlock, nextBody),
        { expectedRevisionId: session.expectedRevisionId },
      );
      await Promise.all([refresh(), refreshFiles()]);
      return true;
    } catch (err) {
      setSaveError(err instanceof Error ? err.message : "Could not save this note.");
      return false;
    } finally {
      setIsSaving(false);
    }
  }, [refresh, refreshFiles, toMarkdown, visualHtml]);

  const clearEditingSession = useCallback(() => {
    editSessionRef.current = null;
    setEditingPath(null);
    setSaveError(null);
    setVisualHtml(toVisualHtml(body));
  }, [body, toVisualHtml]);

  function startEditing() {
    const initialHtml = toVisualHtml(body);
    editSessionRef.current = {
      vaultCacheKey,
      mode,
      path,
      frontmatterBlock,
      writeFile,
      initialBody: body,
      expectedRevisionId: currentRevisionId ?? null,
    };
    setVisualHtml(initialHtml);
    setSaveError(null);
    setEditingPath(path);
  }

  function discard() {
    clearEditingSession();
  }

  async function save() {
    const ok = await saveToBoundVault();
    if (ok) {
      clearEditingSession();
    }
  }

  useEffect(() => {
    if (!editSessionRef.current || editingPath !== path) {
      return;
    }
    if (editSessionRef.current.vaultCacheKey === vaultCacheKey) {
      return;
    }

    let cancelled = false;

    void (async () => {
      if (hasUnsavedEdits()) {
        const saveFirst = window.confirm(
          "Vault mode changed while you were editing. Save this note to the vault you started in?",
        );
        if (cancelled) return;
        if (saveFirst) {
          const saved = await saveToBoundVault();
          if (!saved) {
            return;
          }
        }
      }
      if (!cancelled) {
        clearEditingSession();
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [
    vaultCacheKey,
    editingPath,
    path,
    hasUnsavedEdits,
    saveToBoundVault,
    clearEditingSession,
  ]);

  useEffect(() => {
    if (loadedNoteId) {
      setStableNoteId(loadedNoteId);
      return;
    }
    if (!userId) {
      setStableNoteId(null);
      return;
    }
    const storage = getClientVaultStorage();
    if (!isRevisionCapableStorage(storage)) return;
    void storage.getNoteHead(userId, path).then((head) => {
      setStableNoteId(head?.noteId ?? null);
    });
  }, [userId, path, content, loadedNoteId]);

  useEffect(() => {
    if (editingPath !== path) {
      setVaultEditGuard(null);
      return;
    }

    const guard: VaultEditGuard = {
      hasUnsavedEdits,
      saveToBoundVault,
      discardEdits: clearEditingSession,
    };
    setVaultEditGuard(guard);

    return () => {
      setVaultEditGuard(null);
    };
  }, [editingPath, path, hasUnsavedEdits, saveToBoundVault, clearEditingSession]);

  const title =
    frontmatter?.title || path.split("/").pop()?.replace(/\.md$/, "") || "Untitled";
  const folder = path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : null;

  if (isLoading) {
    return (
      <div className="flex h-full flex-col">
        <div className="h-12 shrink-0 border-b border-border bg-card" />
        <div className="flex-1 overflow-hidden px-4 py-6">
          <div className="sq-panel mx-auto w-full max-w-[var(--measure)] space-y-4 border border-border bg-[var(--paper)] p-10">
            <Skeleton className="h-8 w-[55%]" />
            <Skeleton className="h-3 w-[30%]" />
            <Skeleton className="h-64 w-full" />
          </div>
        </div>
      </div>
    );
  }

  // Empty string "" is a valid existing note; only undefined means not loaded / missing.
  if (error || content === undefined) {
    return (
      <div className="flex h-full flex-col items-center justify-center px-6 text-center">
        <FileQuestion className="h-7 w-7 text-[var(--text-faint)]" strokeWidth={1.25} />
        <p className="mt-4 font-serif text-[20px] text-[var(--text-strong)]">
          There&rsquo;s no note at that path.
        </p>
        <p className="mt-1.5 font-mono text-[12px] text-[var(--text-faint)]">{path}</p>
        <Link
          href={homeHref}
          className="mt-5 text-[13px] font-medium text-primary underline-offset-4 hover:underline"
        >
          Back to the desk
        </Link>
      </div>
    );
  }

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="shrink-0 border-b border-border bg-card">
        <div className="mx-auto w-full max-w-[calc(var(--measure)+2rem)] px-2">
          {stableNoteId && mode === "local" ? (
            <div className="pb-2 pt-2">
              <ConflictResolutionPanel filterNoteId={stableNoteId} />
            </div>
          ) : null}
          {isEditing ? (
            <EditorRibbon
              onCommand={handleCommand}
              onSave={save}
              onCancel={discard}
              isSaving={isSaving}
            />
          ) : (
            <div className="flex h-12 items-center gap-3">
              <span className="truncate font-mono text-[11.5px] text-[var(--text-faint)]">
                {path}
              </span>
              <span className="ml-auto flex shrink-0 items-center gap-3 text-[11px] tabular-nums text-[var(--text-faint)]">
                <span>{wordCount} words</span>
                {wikilinks.length > 0 ? (
                  <span className="flex items-center gap-1">
                    <Link2 className="h-3 w-3" strokeWidth={1.5} />
                    {wikilinks.length}
                  </span>
                ) : null}
              </span>
              <Button type="button" onClick={startEditing} variant="outline" size="sm">
                <Pencil className="h-3.5 w-3.5" strokeWidth={1.5} />
                Edit
              </Button>
            </div>
          )}
        </div>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto px-2.5 py-4 sm:px-6 sm:py-8">
        <article
          className={cn(
            "sq-panel mx-auto w-full max-w-[var(--measure)] border border-border bg-[var(--paper)] px-5 py-7 shadow-[var(--shadow-raised)] sm:px-12 sm:py-14",
          )}
        >
          <header className="mb-7 sm:mb-8">
            {folder ? (
              <p className="mb-2 font-mono text-[11px] uppercase tracking-[0.08em] text-[var(--text-faint)]">
                {folder}
              </p>
            ) : null}
            <h1 className="font-serif text-[clamp(24px,6.6vw,30px)] font-normal leading-[1.14] tracking-[-0.022em] text-[var(--text-strong)] sm:text-[clamp(28px,3.4vw,38px)] sm:leading-[1.12] sm:tracking-[-0.025em]">
              {title}
            </h1>

            <div className="mt-3.5 flex flex-wrap items-center gap-x-4 gap-y-1.5 border-t border-border pt-2.5 text-[12px] text-[var(--text-faint)] sm:mt-4 sm:gap-y-2 sm:pt-3 sm:text-[11.5px]">
              {frontmatter?.type ? (
                <span className="capitalize">{frontmatter.type}</span>
              ) : null}
              {frontmatter?.updated ? (
                <span className="flex items-center gap-1.5">
                  <Clock className="h-3 w-3" strokeWidth={1.5} />
                  {new Date(frontmatter.updated).toLocaleDateString()}
                </span>
              ) : null}
              <span>{wordCount} words</span>
              {frontmatter?.tags?.length ? (
                <span className="flex flex-wrap items-center gap-2">
                  <Tag className="h-3 w-3" strokeWidth={1.5} />
                  {frontmatter.tags.map((tag: string) => (
                    <span key={tag} className="text-[0.96em] text-[var(--text-muted)]">
                      {tag}
                    </span>
                  ))}
                </span>
              ) : null}
            </div>
          </header>

          {isEditing ? (
            <>
              <div
                ref={visualRef}
                contentEditable
                suppressContentEditableWarning
                onInput={(event) => setVisualHtml(event.currentTarget.innerHTML)}
                data-placeholder="Start writing…"
                className="typeset typeset-note min-h-[420px] w-full outline-none"
              />

              {saveError ? (
                <p className="mt-4 text-[12.5px] text-destructive">{saveError}</p>
              ) : null}
            </>
          ) : (
            <MarkdownContent content={wikiLinkedBody} variant="note" />
          )}

          {!isEditing && (wikilinks.length > 0 || backlinks.length > 0 || backlinksLoading) ? (
            <footer className="mt-10 space-y-6 border-t border-border pt-4 sm:mt-12 sm:pt-5">
              {wikilinks.length > 0 ? (
                <div>
                  <p className="eyebrow">Links out</p>
                  <div className="mt-3 flex flex-wrap gap-1.5">
                    {wikilinks.map((link: string) => (
                      <Link
                        key={link}
                        href={hrefForNote(resolveVaultLinkTarget(link, files) || link)}
                        className="sq-control border border-border px-2 py-1 text-[11.5px] text-[var(--text-muted)] outline-none hover:border-[color-mix(in_oklab,var(--brand),transparent_55%)] hover:text-[var(--brand-deep)] sm:text-[12px]"
                      >
                        {link}
                      </Link>
                    ))}
                  </div>
                </div>
              ) : null}

              <div>
                <p className="eyebrow">Backlinks</p>
                {backlinksLoading ? (
                  <p className="mt-3 text-[12px] text-[var(--text-faint)]">Loading backlinks…</p>
                ) : backlinks.length === 0 ? (
                  <p className="mt-3 text-[12px] text-[var(--text-faint)]">
                    No other notes link here yet.
                  </p>
                ) : (
                  <div className="mt-3 flex flex-wrap gap-1.5">
                    {backlinks.map((link) => (
                      <Link
                        key={link.path}
                        href={hrefForNote(link.path)}
                        className="sq-control border border-border px-2 py-1 text-[11.5px] text-[var(--text-muted)] outline-none hover:border-[color-mix(in_oklab,var(--brand),transparent_55%)] hover:text-[var(--brand-deep)] sm:text-[12px]"
                      >
                        {link.title || link.path.split("/").pop()?.replace(/\.md$/, "") || link.path}
                      </Link>
                    ))}
                  </div>
                )}
              </div>
            </footer>
          ) : null}
        </article>
      </div>
    </div>
  );
}
