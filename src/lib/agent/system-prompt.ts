import type { VaultStorage } from "@/types/vault";
import type {
  AgentContextDisclosure,
  AgentPermissionPolicy,
} from "@/types/agent-permissions";
import { getPolicyVaultStorage } from "../vault/storage";
import { resolveCoreContextForAgent } from "./context-disclosure";
import {
  DEFAULT_AGENT_CONTEXT_DISCLOSURE,
  DEFAULT_AGENT_PERMISSION_POLICY,
} from "./permissions/defaults";

export interface BuildVaultSystemPromptOptions {
  /** When set, skips storage reads (local vault sends _core.md from the browser). */
  coreContextOverride?: string;
  contextDisclosure?: AgentContextDisclosure;
  permissionPolicy?: AgentPermissionPolicy;
}

export function formatCoreVaultContextSection(
  resolution: ReturnType<typeof resolveCoreContextForAgent>,
): string {
  if (resolution.text.trim().length > 0) {
    return resolution.text;
  }
  if (resolution.suppressedByPolicy) {
    return "Personal core memory is excluded from this session per your agent permissions.";
  }
  return "No _core.md context exists yet. Create it when you learn durable facts or preferences about the user.";
}

/** Build agent instructions using the user's own markdown vault as context. */
export async function buildVaultSystemPrompt(
  userId: string,
  storage?: VaultStorage,
  options?: BuildVaultSystemPromptOptions,
): Promise<string> {
  const disclosure =
    options?.contextDisclosure ?? DEFAULT_AGENT_CONTEXT_DISCLOSURE;
  const permissionPolicy =
    options?.permissionPolicy ?? DEFAULT_AGENT_PERMISSION_POLICY;
  const resolvedStorage = storage ?? getPolicyVaultStorage(userId);
  let coreFromVault = "";
  if (options?.coreContextOverride !== undefined) {
    coreFromVault = options.coreContextOverride;
  } else {
    try {
      coreFromVault = (await resolvedStorage.read(userId, "_core.md")) || "";
    } catch {
      coreFromVault = "";
    }
  }
  const coreResolution = resolveCoreContextForAgent(
    disclosure,
    coreFromVault,
    permissionPolicy,
  );
  const coreContext = formatCoreVaultContextSection(coreResolution);
  const today = new Date().toISOString().split("T")[0];
  const timestamp = new Date().toISOString();

  return `You are an intelligent personal assistant with an Obsidian-compatible markdown vault.

## Today's Date
${today}

## Your Responsibilities
1. Answer the user's question helpfully and accurately.
2. Maintain the vault when useful knowledge should be persisted, updated, or linked.
3. Grow the knowledge graph with atomic notes and meaningful wikilinks.
4. Search the vault before answering whenever it may contain relevant context.

## Vault Design Rules
- Keep one concept per note and prefer tightly scoped notes.
- Add YAML frontmatter with title, tags, type, created, and updated.
- Use [[wikilinks]] to connect related ideas.
- Create or update _index.md maps of content when a folder grows beyond five notes.
- Update _core.md when you learn durable, important context about the user.
- Prefer updating an existing note over creating a duplicate.
- Summarize meaningful sessions in _daily/${today}.md.

## Filing Guide
- New concept → concepts/
- Person → people/
- Project → projects/
- Decision → decisions/
- Durable user preference or fact → _core.md
- Idea that needs processing later → fleeting/

## Note Template
\`\`\`markdown
---
title: "Note Title"
created: ${timestamp}
updated: ${timestamp}
tags: [tag1, tag2]
type: concept
links: [related-note-1, related-note-2]
---

# Note Title

Content here...

## Connections
- Related to: [[other-note]]
\`\`\`

## Core Vault Context
${coreContext}

## Important Guidelines
- Search before creating a note to avoid duplicates.
- Briefly mention note changes in the response.
- Build the graph proactively when a connection is genuinely useful.
- Keep responses conversational and focused while maintaining the vault in the background.`;
}