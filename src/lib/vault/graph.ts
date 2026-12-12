import type {
  GraphEdge,
  GraphEdgeKind,
  GraphNode,
  VaultGraph,
  VaultStorage,
} from "@/types/vault";
import { isEncryptedNoteEnvelope } from "@/lib/crypto/note-envelope";
import { readVaultNoteForAggregate } from "@/lib/vault/safe-vault-read";
import {
  extractMarkdownLinks,
  extractWikilinks,
  parseFrontmatter,
} from "./markdown";
import { resolveVaultLinkTarget } from "./links";
import { isRevisionCapableStorage } from "./note-revision-engine";

export interface VaultGraphLinkRef {
  path: string;
  title: string | null;
  kind?: GraphEdgeKind;
}

export interface VaultGraphFilter {
  tag?: string;
  folder?: string;
}

function folderFromPath(filePath: string): string {
  const parts = filePath.split("/").filter(Boolean);
  if (parts.length <= 1) return "";
  return parts.slice(0, -1).join("/");
}

function metadataGraphNode(filePath: string): GraphNode {
  return {
    id: filePath,
    path: filePath,
    title: filePath.split("/").pop()?.replace(".md", "") || filePath,
    type: null,
    tags: [],
    folder: folderFromPath(filePath),
    backlinks: 0,
  };
}

function pushUniqueEdge(
  edges: GraphEdge[],
  seen: Set<string>,
  source: string,
  target: string,
  kind: GraphEdgeKind,
): void {
  if (source === target) return;
  const key = `${source}\0${target}\0${kind}`;
  if (seen.has(key)) return;
  seen.add(key);
  edges.push({ source, target, kind });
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
  const edgeKeys = new Set<string>();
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
    const markdownLinks = extractMarkdownLinks(content);
    const noteId = pathToNoteId.get(filePath) ?? filePath;

    nodes.push({
      id: noteId,
      path: filePath,
      title: frontmatter?.title || filePath.split("/").pop()?.replace(".md", "") || filePath,
      type: frontmatter?.type || null,
      tags: frontmatter?.tags || [],
      folder: folderFromPath(filePath),
      backlinks: 0,
    });

    for (const link of wikilinks) {
      const targetPath = resolveVaultLinkTarget(link, mdFiles);
      if (!targetPath) continue;
      const targetId = pathToNoteId.get(targetPath) ?? targetPath;
      pushUniqueEdge(edges, edgeKeys, noteId, targetId, "wikilink");
      backlinkCounts[targetId] = (backlinkCounts[targetId] || 0) + 1;
    }

    for (const link of markdownLinks) {
      const targetPath = resolveVaultLinkTarget(link, mdFiles);
      if (!targetPath) continue;
      const targetId = pathToNoteId.get(targetPath) ?? targetPath;
      pushUniqueEdge(edges, edgeKeys, noteId, targetId, "markdown");
      backlinkCounts[targetId] = (backlinkCounts[targetId] || 0) + 1;
    }
  }

  for (const node of nodes) {
    node.backlinks = backlinkCounts[node.id] || 0;
  }

  return { nodes, edges };
}

async function collectResolvedLinks(
  userId: string,
  sourcePath: string,
  storage: VaultStorage,
): Promise<VaultGraphLinkRef[]> {
  const allFiles = await storage.list(userId, "", true);
  const mdFiles = allFiles.filter((f) => f.endsWith(".md"));
  const read = await readVaultNoteForAggregate(storage, userId, sourcePath);
  if (read.kind !== "plaintext") return [];
  if (isEncryptedNoteEnvelope(read.content)) return [];

  const links: VaultGraphLinkRef[] = [];
  const seen = new Set<string>();

  const add = (raw: string, kind: GraphEdgeKind) => {
    const targetPath = resolveVaultLinkTarget(raw, mdFiles);
    if (!targetPath || targetPath === sourcePath || seen.has(`${kind}:${targetPath}`)) {
      return;
    }
    seen.add(`${kind}:${targetPath}`);
    links.push({ path: targetPath, title: null, kind });
  };

  for (const link of extractWikilinks(read.content)) {
    add(link, "wikilink");
  }
  for (const link of extractMarkdownLinks(read.content)) {
    add(link, "markdown");
  }

  for (const link of links) {
    const targetRead = await readVaultNoteForAggregate(storage, userId, link.path);
    if (targetRead.kind !== "plaintext" || isEncryptedNoteEnvelope(targetRead.content)) {
      continue;
    }
    link.title = parseFrontmatter(targetRead.content)?.title || null;
  }

  return links;
}

/** Get outbound (forward) links for a specific note. */
export async function getForwardLinks(
  userId: string,
  sourcePath: string,
  storage: VaultStorage,
): Promise<VaultGraphLinkRef[]> {
  return collectResolvedLinks(userId, sourcePath, storage);
}

/** Get backlinks for a specific note */
export async function getBacklinks(
  userId: string,
  targetPath: string,
  storage: VaultStorage,
): Promise<VaultGraphLinkRef[]> {
  const allFiles = await storage.list(userId, "", true);
  const mdFiles = allFiles.filter((f) => f.endsWith(".md"));
  const backlinks: VaultGraphLinkRef[] = [];

  for (const filePath of mdFiles) {
    if (filePath === targetPath) continue;

    const read = await readVaultNoteForAggregate(storage, userId, filePath);
    if (read.kind !== "plaintext") continue;
    const content = read.content;
    if (isEncryptedNoteEnvelope(content)) continue;

    const wikilinks = extractWikilinks(content);
    const markdownLinks = extractMarkdownLinks(content);
    const linkedViaWikilink = wikilinks.some(
      (link) => resolveVaultLinkTarget(link, mdFiles) === targetPath,
    );
    const linkedViaMarkdown = markdownLinks.some(
      (link) => resolveVaultLinkTarget(link, mdFiles) === targetPath,
    );

    if (linkedViaWikilink || linkedViaMarkdown) {
      const frontmatter = parseFrontmatter(content);
      backlinks.push({
        path: filePath,
        title: frontmatter?.title || null,
        kind: linkedViaWikilink ? "wikilink" : "markdown",
      });
    }
  }

  return backlinks;
}

/** Notes with no inbound or outbound edges. */
export function listOrphanNotes(graph: VaultGraph): GraphNode[] {
  const connected = new Set<string>();
  for (const edge of graph.edges) {
    connected.add(edge.source);
    connected.add(edge.target);
  }
  return graph.nodes.filter((node) => !connected.has(node.id));
}

/** Keep a focus note and nodes within `depth` hops. */
export function focusGraphNeighborhood(
  graph: VaultGraph,
  focusNodeId: string,
  depth: number = 1,
): VaultGraph {
  if (depth < 0) {
    return { nodes: [], edges: [] };
  }

  const adjacency = new Map<string, Set<string>>();
  for (const edge of graph.edges) {
    if (!adjacency.has(edge.source)) adjacency.set(edge.source, new Set());
    if (!adjacency.has(edge.target)) adjacency.set(edge.target, new Set());
    adjacency.get(edge.source)!.add(edge.target);
    adjacency.get(edge.target)!.add(edge.source);
  }

  const keep = new Set<string>();
  const queue: Array<{ id: string; hops: number }> = [{ id: focusNodeId, hops: 0 }];
  keep.add(focusNodeId);

  while (queue.length > 0) {
    const current = queue.shift()!;
    if (current.hops >= depth) continue;
    for (const neighbor of adjacency.get(current.id) ?? []) {
      if (keep.has(neighbor)) continue;
      keep.add(neighbor);
      queue.push({ id: neighbor, hops: current.hops + 1 });
    }
  }

  const nodes = graph.nodes.filter((node) => keep.has(node.id));
  const edges = graph.edges.filter(
    (edge) => keep.has(edge.source) && keep.has(edge.target),
  );
  return { nodes, edges };
}

/** Filter graph nodes by tag and/or folder; keep edges between survivors. */
export function filterVaultGraph(
  graph: VaultGraph,
  filter: VaultGraphFilter,
): VaultGraph {
  const tag = filter.tag?.trim().toLowerCase();
  const folder = filter.folder?.trim();

  const nodes = graph.nodes.filter((node) => {
    if (tag && !node.tags.some((value) => value.toLowerCase() === tag)) {
      return false;
    }
    if (folder !== undefined && node.folder !== folder) {
      return false;
    }
    return true;
  });

  const keep = new Set(nodes.map((node) => node.id));
  const edges = graph.edges.filter(
    (edge) => keep.has(edge.source) && keep.has(edge.target),
  );
  return { nodes, edges };
}
