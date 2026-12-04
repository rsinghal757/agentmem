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
    const folders = authoritative.folders.filter((folder) =>
      proposed.folders.some(
        (candidate) =>
          normalizeFolder(candidate) === normalizeFolder(folder),
      ),
    );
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
  const trimmed = folder.trim().replace(/^\/+/, "").replace(/\/+$/, "");
  return trimmed.length === 0 ? "" : `${trimmed}/`;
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