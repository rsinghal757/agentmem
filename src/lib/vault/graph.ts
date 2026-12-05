import type { GraphNode, GraphEdge, VaultGraph, VaultStorage } from "@/types/vault";
import { isEncryptedNoteEnvelope } from "@/lib/crypto/note-envelope";
import { readVaultNoteForAggregate } from "@/lib/vault/safe-vault-read";
import { parseFrontmatter, extractWikilinks } from "./markdown";
import { resolveVaultLinkTarget } from "./links";
import { isRevisionCapableStorage } from "./note-revision-engine";

function metadataGraphNode(filePath: string): GraphNode {
  return {
    id: filePath,
    path: filePath,
    title: filePath.split("/").pop()?.replace(".md", "") || filePath,
    type: null,
    tags: [],
    backlinks: 0,
  };
}

/** Build a graph from all vault files for a user */
export async function buildVaultGraph(
  userId: string,
  storage: VaultStorage,
): Promise<VaultGraph> {
  const allFiles = await storage.list(userId, "", true);
  const mdFiles = allFiles.filter((f) => f.endsWith(".md"));

  const pathToNoteId = new Map<string, string>();
  if (isRevisionCapableStorage(storage)) {
    const heads = await storage.listNoteHeads(userId);
    for (const head of heads) {
      pathToNoteId.set(head.path, head.noteId);
    }
  }

  const nodes: GraphNode[] = [];
  const edges: GraphEdge[] = [];
  const backlinkCounts: Record<string, number> = {};

  for (const filePath of mdFiles) {
    const read = await readVaultNoteForAggregate(storage, userId, filePath);
    if (read.kind === "missing") continue;
    if (read.kind === "encrypted_locked") {
      nodes.push(metadataGraphNode(filePath));
      continue;
    }
    const content = read.content;
    if (isEncryptedNoteEnvelope(content)) {
      nodes.push(metadataGraphNode(filePath));
      continue;
    }

    const frontmatter = parseFrontmatter(content);
    const wikilinks = extractWikilinks(content);
    const noteId = pathToNoteId.get(filePath) ?? filePath;

    nodes.push({
      id: noteId,
      path: filePath,
      title: frontmatter?.title || filePath.split("/").pop()?.replace(".md", "") || filePath,
      type: frontmatter?.type || null,
      tags: frontmatter?.tags || [],
      backlinks: 0,
    });

    for (const link of wikilinks) {
      const targetPath = resolveVaultLinkTarget(link, mdFiles);
      if (targetPath) {
        const targetId = pathToNoteId.get(targetPath) ?? targetPath;
        edges.push({ source: noteId, target: targetId });
        backlinkCounts[targetId] = (backlinkCounts[targetId] || 0) + 1;
      }
    }
  }

  for (const node of nodes) {
    node.backlinks = backlinkCounts[node.id] || 0;
  }

  return { nodes, edges };
}

/** Get backlinks for a specific note */
export async function getBacklinks(
  userId: string,
  targetPath: string,
  storage: VaultStorage,
): Promise<{ path: string; title: string | null }[]> {
  const allFiles = await storage.list(userId, "", true);
  const mdFiles = allFiles.filter((f) => f.endsWith(".md"));
  const backlinks: { path: string; title: string | null }[] = [];

  const targetName = targetPath.split("/").pop()?.replace(".md", "") || "";

  for (const filePath of mdFiles) {
    if (filePath === targetPath) continue;

    const read = await readVaultNoteForAggregate(storage, userId, filePath);
    if (read.kind !== "plaintext") continue;
    const content = read.content;
    if (isEncryptedNoteEnvelope(content)) continue;

    const wikilinks = extractWikilinks(content);
    const linksToTarget = wikilinks.some(
      (link) =>
        link === targetName ||
        link === targetPath ||
        link === targetPath.replace(".md", ""),
    );

    if (linksToTarget) {
      const frontmatter = parseFrontmatter(content);
      backlinks.push({
        path: filePath,
        title: frontmatter?.title || null,
      });
    }
  }

  return backlinks;
}