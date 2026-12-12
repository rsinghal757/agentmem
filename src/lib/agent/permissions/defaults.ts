import type {
  AgentContextDisclosure,
  AgentPermissionPolicy,
  AgentSettings,
} from "@/types/agent-permissions";

export const DEFAULT_AGENT_PERMISSION_POLICY: AgentPermissionPolicy = {
  readScope: { kind: "vault" },
  allowCreate: true,
  allowUpdate: true,
  allowDelete: false,
  allowLink: true,
  requireApprovalForDelete: true,
  requireApprovalForWriteOnExisting: true,
  substantialNoteWordThreshold: 80,
  requireApprovalForLink: false,
  folderPermissions: [],
};

export const DEFAULT_AGENT_CONTEXT_DISCLOSURE: AgentContextDisclosure = {
  includeCoreMemory: true,
  excludedPathPrefixes: [],
  showNotesUsedInTurn: true,
};

export const DEFAULT_AGENT_SETTINGS: AgentSettings = {
  policy: DEFAULT_AGENT_PERMISSION_POLICY,
  contextDisclosure: DEFAULT_AGENT_CONTEXT_DISCLOSURE,
};