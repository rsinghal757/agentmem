import type {
  AgentContextDisclosure,
  AgentPermissionPolicy,
  AgentSettings,
} from "@/types/agent-permissions";
import {
  agentContextDisclosureSchema,
  agentPermissionPolicySchema,
  agentSettingsSchema,
} from "@/types/agent-permissions";
import {
  DEFAULT_AGENT_CONTEXT_DISCLOSURE,
  DEFAULT_AGENT_PERMISSION_POLICY,
  DEFAULT_AGENT_SETTINGS,
} from "./defaults";

/** Parse stored JSON; fall back to safe defaults on corruption. */
export function parseAgentPermissionPolicy(
  raw: unknown,
): AgentPermissionPolicy {
  const parsed = agentPermissionPolicySchema.safeParse(raw);
  if (parsed.success) {
    return parsed.data;
  }
  return { ...DEFAULT_AGENT_PERMISSION_POLICY };
}

export function parseAgentContextDisclosure(
  raw: unknown,
): AgentContextDisclosure {
  const parsed = agentContextDisclosureSchema.safeParse(raw);
  if (parsed.success) {
    return parsed.data;
  }
  return { ...DEFAULT_AGENT_CONTEXT_DISCLOSURE };
}

export function parseAgentSettings(raw: unknown): AgentSettings {
  const parsed = agentSettingsSchema.safeParse(raw);
  if (parsed.success) {
    return parsed.data;
  }
  return { ...DEFAULT_AGENT_SETTINGS };
}

/**
 * Merge a client-supplied policy with the authoritative copy.
 * Clients may only tighten gates (never relax destructive or read restrictions).
 */
export function mergeAuthoritativeAgentPolicy(
  authoritative: AgentPermissionPolicy,
  clientProposal: unknown,
): AgentPermissionPolicy {
  const proposed = parseAgentPermissionPolicy(clientProposal);
  const readScope = mergeReadScope(authoritative.readScope, proposed.readScope);

  return {
    readScope,
    allowCreate: authoritative.allowCreate && proposed.allowCreate,
    allowUpdate: authoritative.allowUpdate && proposed.allowUpdate,
    allowDelete: authoritative.allowDelete && proposed.allowDelete,
    allowLink: authoritative.allowLink && proposed.allowLink,
    requireApprovalForDelete:
      authoritative.requireApprovalForDelete || proposed.requireApprovalForDelete,
    requireApprovalForWriteOnExisting:
      authoritative.requireApprovalForWriteOnExisting ||
      proposed.requireApprovalForWriteOnExisting,
    substantialNoteWordThreshold: Math.min(
      authoritative.substantialNoteWordThreshold,
      proposed.substantialNoteWordThreshold,
    ),
    requireApprovalForLink:
      authoritative.requireApprovalForLink || proposed.requireApprovalForLink,
  };
}

function mergeReadScope(
  authoritative: AgentPermissionPolicy["readScope"],
  proposed: AgentPermissionPolicy["readScope"],
): AgentPermissionPolicy["readScope"] {
  if (authoritative.kind === "none" || proposed.kind === "none") {
    return { kind: "none" };
  }
  if (authoritative.kind === "vault" && proposed.kind === "vault") {
    return { kind: "vault" };
  }
  if (authoritative.kind === "folders" && proposed.kind === "folders") {
    const folders = intersectFolderScopes(authoritative.folders, proposed.folders);
    if (folders.length === 0) {
      return { kind: "none" };
    }
    return { kind: "folders", folders };
  }
  if (authoritative.kind === "folders" && proposed.kind === "vault") {
    return authoritative;
  }
  if (authoritative.kind === "vault" && proposed.kind === "folders") {
    return proposed;
  }
  return authoritative;
}

function normalizeFolder(folder: string): string {
  const trimmed = folder
    .trim()
    .replace(/^\/+/, "")
    .replace(/\/+$/, "")
    .toLowerCase();
  return trimmed.length === 0 ? "" : `${trimmed}/`;
}

/** Folder keys for hierarchy checks (lowercase, trailing slash). */
export function normalizeFolderKey(folder: string): string {
  return normalizeFolder(folder);
}

export function foldersOverlap(a: string, b: string): boolean {
  const na = normalizeFolderKey(a);
  const nb = normalizeFolderKey(b);
  if (na.length === 0 || nb.length === 0) {
    return true;
  }
  return na === nb || na.startsWith(nb) || nb.startsWith(na);
}

export function moreSpecificFolder(a: string, b: string): string {
  const na = normalizeFolderKey(a);
  const nb = normalizeFolderKey(b);
  if (na === nb) {
    return a.trim();
  }
  if (na.startsWith(nb)) {
    return a.trim();
  }
  if (nb.startsWith(na)) {
    return b.trim();
  }
  return a.trim();
}

export function intersectFolderScopes(
  authoritativeFolders: string[],
  proposedFolders: string[],
): string[] {
  const merged: string[] = [];
  for (const authFolder of authoritativeFolders) {
    for (const propFolder of proposedFolders) {
      if (foldersOverlap(authFolder, propFolder)) {
        merged.push(moreSpecificFolder(authFolder, propFolder));
      }
    }
  }
  const byKey = new Map<string, string>();
  for (const folder of merged) {
    byKey.set(normalizeFolderKey(folder), folder.trim());
  }
  return [...byKey.values()];
}

export function mergeAuthoritativeContextDisclosure(
  authoritative: AgentContextDisclosure,
  clientProposal: unknown,
): AgentContextDisclosure {
  const proposed = parseAgentContextDisclosure(clientProposal);
  const excluded = new Set([
    ...authoritative.excludedPathPrefixes.map(normalizeExcludedPrefix),
    ...proposed.excludedPathPrefixes.map(normalizeExcludedPrefix),
  ]);
  return {
    includeCoreMemory:
      authoritative.includeCoreMemory && proposed.includeCoreMemory,
    excludedPathPrefixes: [...excluded],
    showNotesUsedInTurn:
      authoritative.showNotesUsedInTurn || proposed.showNotesUsedInTurn,
  };
}

function normalizeExcludedPrefix(prefix: string): string {
  const trimmed = prefix.trim().replace(/^\/+/, "");
  return trimmed;
}