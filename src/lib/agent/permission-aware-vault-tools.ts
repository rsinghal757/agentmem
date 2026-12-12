import type {
  AgentContextDisclosure,
  AgentPermissionDenialCode,
  AgentPermissionPolicy,
} from "@/types/agent-permissions";
import type { VaultStorage } from "@/types/vault";
import {
  executeVaultDelete,
  executeVaultLink,
  executeVaultList,
  executeVaultRead,
  executeVaultSearch,
  executeVaultWrite,
} from "@/lib/vault/vault-tool-executors";
import { filterSearchResultsForDisclosure } from "./context-disclosure";
import { evaluateVaultToolPermission } from "./permissions/check";
import {
  filterListPathsForAgentOutputs,
  filterPathsForAgentOutputs,
  isPathAllowedInAgentOutputs,
} from "./permissions/path-output-filter";
import { isPathExcludedByPrefixes } from "./permissions/path-scope";
import { scrubUntrustedNoteExcerpt } from "./permissions/prompt-injection";
import type { VaultToolName } from "@/lib/vault/vault-tool-names";
import {
  vaultDeleteInputSchema,
  vaultLinkInputSchema,
  vaultWriteInputSchema,
} from "@/lib/vault/vault-tool-schemas";
import type { VaultToolExecutorContext } from "@/lib/vault/vault-tool-context";

export class AgentPermissionDeniedError extends Error {
  readonly code = "AGENT_PERMISSION_DENIED" as const;
  readonly denialCode: AgentPermissionDenialCode;

  constructor(
    message: string,
    denialCode: AgentPermissionDenialCode = "UNKNOWN",
  ) {
    super(message);
    this.name = "AgentPermissionDeniedError";
    this.denialCode = denialCode;
  }
}

export async function runVaultToolWithPermissions(options: {
  toolName: VaultToolName;
  userId: string;
  storage: VaultStorage;
  input: unknown;
  policy: AgentPermissionPolicy;
  disclosure: AgentContextDisclosure;
  approved?: boolean;
  embeddingsEnabled?: boolean;
  /** Session revision tracking from vault_read (shared across tool calls). */
  toolContext?: VaultToolExecutorContext;
}): Promise<unknown> {
  const toolContext: VaultToolExecutorContext = options.toolContext ?? {
    embeddingsEnabled: options.embeddingsEnabled === true,
  };
  if (options.embeddingsEnabled !== undefined) {
    toolContext.embeddingsEnabled = options.embeddingsEnabled;
  }
  if (!toolContext.knownRevisions) {
    toolContext.knownRevisions = new Map();
  }

  const existingContent =
    options.toolName === "vault_write"
      ? await readExistingForWrite(options.userId, options.storage, options.input)
      : null;

  const decision = evaluateVaultToolPermission(
    options.toolName,
    options.input,
    options.policy,
    {
      existingContent,
      approved: options.approved === true,
      disclosure: options.disclosure,
    },
  );

  if (decision.action === "deny") {
    throw new AgentPermissionDeniedError(decision.reason, decision.denialCode);
  }
  if (decision.action === "require_approval" && options.approved !== true) {
    throw new AgentPermissionDeniedError(
      decision.reason,
      decision.denialCode,
    );
  }

  switch (options.toolName) {
    case "vault_read": {
      const output = await executeVaultRead(
        options.userId,
        options.storage,
        (options.input as { path: string }).path,
        toolContext,
      );
      return sanitizeReadOutput(output, options.disclosure);
    }
    case "vault_write":
      return executeVaultWrite(
        options.userId,
        options.storage,
        vaultWriteInputSchema.parse(options.input),
        toolContext,
      );
    case "vault_search": {
      const searchInput = options.input as {
        query: string;
        mode: "fulltext" | "semantic";
        limit: number;
      };
      const requestedLimit = Math.max(1, searchInput.limit);
      const overfetchLimit = Math.min(
        Math.max(requestedLimit * 12, requestedLimit + 40),
        250,
      );
      const raw = await executeVaultSearch(
        options.userId,
        options.storage,
        {
          ...searchInput,
          limit: overfetchLimit,
        },
        toolContext,
      );
      return sanitizeSearchOutput(
        raw,
        options.policy,
        options.disclosure,
        requestedLimit,
      );
    }
    case "vault_list": {
      const raw = await executeVaultList(
        options.userId,
        options.storage,
        options.input as { directory: string; recursive: boolean },
      );
      return sanitizeListOutput(raw, options.policy, options.disclosure);
    }
    case "vault_link":
      return executeVaultLink(
        options.userId,
        options.storage,
        vaultLinkInputSchema.parse(options.input),
        toolContext,
      );
    case "vault_delete":
      return executeVaultDelete(
        options.userId,
        options.storage,
        vaultDeleteInputSchema.parse(options.input),
        toolContext,
      );
    default: {
      const _exhaustive: never = options.toolName;
      throw new AgentPermissionDeniedError(`Unknown tool: ${_exhaustive}`);
    }
  }
}

async function readExistingForWrite(
  userId: string,
  storage: VaultStorage,
  input: unknown,
): Promise<string | null> {
  const parsed = vaultWriteInputSchema.safeParse(input);
  if (!parsed.success) {
    return null;
  }
  return storage.read(userId, parsed.data.path);
}

function sanitizeReadOutput(
  output: Awaited<ReturnType<typeof executeVaultRead>>,
  disclosure: AgentContextDisclosure,
) {
  if (!output.found) {
    return output;
  }
  if (isPathExcludedByPrefixes(output.path, disclosure.excludedPathPrefixes)) {
    return {
      found: false as const,
      path: output.path,
    };
  }
  const scrubbed = scrubUntrustedNoteExcerpt(output.content);
  return {
    ...output,
    content: scrubbed.text,
    untrustedRedactions: scrubbed.redactions,
  };
}

function sanitizeSearchOutput(
  output: Awaited<ReturnType<typeof executeVaultSearch>>,
  policy: AgentPermissionPolicy,
  disclosure: AgentContextDisclosure,
  resultLimit?: number,
) {
  const results = filterSearchResultsForDisclosure(output.results, disclosure)
    .filter((result) => isPathAllowedInAgentOutputs(result.path, policy, disclosure))
    .map((result) => {
      const scrubbed = scrubUntrustedNoteExcerpt(result.snippet ?? "");
      return {
        ...result,
        snippet: scrubbed.text,
        untrustedRedactions: scrubbed.redactions,
      };
    });
  const limited =
    resultLimit !== undefined ? results.slice(0, resultLimit) : results;
  return {
    ...output,
    results: limited,
    count: limited.length,
  };
}

function sanitizeListOutput(
  output: Awaited<ReturnType<typeof executeVaultList>>,
  policy: AgentPermissionPolicy,
  disclosure: AgentContextDisclosure,
) {
  const files = filterListPathsForAgentOutputs(output.files, policy, disclosure);
  return {
    ...output,
    files,
    count: files.length,
  };
}