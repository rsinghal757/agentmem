export {
  evaluateVaultToolPermission,
  isSubstantialNote,
  vaultToolNeedsServerApproval,
  type PermissionDecision,
} from "./check";
export {
  DEFAULT_AGENT_CONTEXT_DISCLOSURE,
  DEFAULT_AGENT_PERMISSION_POLICY,
  DEFAULT_AGENT_SETTINGS,
} from "./defaults";
export {
  isPathExcludedByPrefixes,
  isPathWithinReadScope,
  listDirectoryWithinReadScope,
} from "./path-scope";
export {
  mergeAuthoritativeAgentPolicy,
  mergeAuthoritativeContextDisclosure,
  parseAgentSettings,
} from "./merge";
export { scrubUntrustedNoteExcerpt } from "./prompt-injection";