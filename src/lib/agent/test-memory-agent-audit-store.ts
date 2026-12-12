import {
  sanitizeAgentEditAuditEntryForStorage,
  type AgentEditAuditEntry,
} from "./agent-edit-audit";
import {
  setAgentEditAuditStore,
  type AgentEditAuditIndexedDb,
} from "@/lib/vault/agent-audit-indexeddb";

export class MemoryAgentEditAuditStore implements Pick<
  AgentEditAuditIndexedDb,
  "append" | "listForUser"
> {
  readonly entries: AgentEditAuditEntry[] = [];
  readonly appendImpl: (entry: AgentEditAuditEntry) => Promise<void>;

  constructor(options?: {
    appendImpl?: (entry: AgentEditAuditEntry) => Promise<void>;
  }) {
    this.appendImpl =
      options?.appendImpl ??
      (async (entry) => {
        this.entries.push(sanitizeAgentEditAuditEntryForStorage(entry));
      });
  }

  async append(entry: AgentEditAuditEntry): Promise<void> {
    await this.appendImpl(sanitizeAgentEditAuditEntryForStorage(entry));
  }

  async listForUser(
    userId: string,
    limit = 50,
  ): Promise<AgentEditAuditEntry[]> {
    return this.entries
      .filter((row) => row.userId === userId)
      .slice(-limit)
      .reverse();
  }
}

export function installMemoryAgentEditAuditStore(
  store?: MemoryAgentEditAuditStore,
): MemoryAgentEditAuditStore {
  const memory = store ?? new MemoryAgentEditAuditStore();
  setAgentEditAuditStore(memory as unknown as AgentEditAuditIndexedDb);
  return memory;
}