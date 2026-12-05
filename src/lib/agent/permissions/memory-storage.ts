import type { AgentSettings, AgentSettingsStorage } from "@/types/agent-permissions";

export class InMemoryAgentSettingsStorage implements AgentSettingsStorage {
  private readonly byUser = new Map<string, AgentSettings>();

  async getSettings(userId: string): Promise<AgentSettings | null> {
    return this.byUser.get(userId) ?? null;
  }

  async saveSettings(userId: string, settings: AgentSettings): Promise<AgentSettings> {
    this.byUser.set(userId, settings);
    return settings;
  }
}