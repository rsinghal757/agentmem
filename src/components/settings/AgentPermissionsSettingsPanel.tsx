"use client";

import { useCallback, useEffect, useState } from "react";
import type { AgentSettings } from "@/types/agent-permissions";
import { DEFAULT_AGENT_SETTINGS } from "@/lib/agent/permissions/defaults";
import { readClientAgentSettings, writeClientAgentSettings } from "@/lib/agent/permissions/client-storage";
import { notifyAgentSettingsChanged } from "@/lib/agent/permissions/agent-settings-events";
import { agentSettingsSwrKey } from "@/hooks/useAgentSettings";
import { mutate } from "swr";
import { useVaultMode } from "@/components/workspace/VaultModeProvider";
import { Button } from "@/components/ui/button";

export function AgentPermissionsSettingsPanel() {
  const { mode: vaultMode, userId } = useVaultMode();
  const [settings, setSettings] = useState<AgentSettings>({
    ...DEFAULT_AGENT_SETTINGS,
  });
  const [status, setStatus] = useState<"idle" | "saving" | "saved" | "error">(
    "idle",
  );

  const load = useCallback(async () => {
    if (userId && vaultMode === "local") {
      setSettings(readClientAgentSettings(userId));
      return;
    }
    const res = await fetch("/api/settings/agent-permissions");
    if (!res.ok) {
      return;
    }
    const data = (await res.json()) as { settings: AgentSettings };
    setSettings(data.settings);
  }, [userId, vaultMode]);

  useEffect(() => {
    void load();
  }, [load]);

  async function save(next: AgentSettings) {
    setSettings(next);
    setStatus("saving");
    try {
      if (userId && vaultMode === "local") {
        writeClientAgentSettings(userId, next);
      }
      const res = await fetch("/api/settings/agent-permissions", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(next),
      });
      if (!res.ok) {
        throw new Error("Save failed");
      }
      const data = (await res.json()) as { settings: AgentSettings };
      setSettings(data.settings);
      if (userId) {
        notifyAgentSettingsChanged(userId);
        void mutate(agentSettingsSwrKey(userId));
      }
      setStatus("saved");
    } catch {
      setStatus("error");
    }
  }

  const { policy, contextDisclosure } = settings;

  return (
    <div className="space-y-6 text-[13px]">
      <section className="space-y-3">
        <h2 className="text-[15px] font-medium text-[var(--text-strong)]">
          Vault access
        </h2>
        <label className="flex items-center gap-2">
          <input
            type="checkbox"
            checked={policy.allowCreate}
            onChange={(e) =>
              void save({
                ...settings,
                policy: { ...policy, allowCreate: e.target.checked },
              })
            }
          />
          Allow creating notes
        </label>
        <label className="flex items-center gap-2">
          <input
            type="checkbox"
            checked={policy.allowUpdate}
            onChange={(e) =>
              void save({
                ...settings,
                policy: { ...policy, allowUpdate: e.target.checked },
              })
            }
          />
          Allow updating notes
        </label>
        <label className="flex items-center gap-2">
          <input
            type="checkbox"
            checked={policy.allowDelete}
            onChange={(e) =>
              void save({
                ...settings,
                policy: { ...policy, allowDelete: e.target.checked },
              })
            }
          />
          Allow delete (still requires approval when enabled)
        </label>
        <label className="flex items-center gap-2">
          <input
            type="checkbox"
            checked={policy.requireApprovalForDelete}
            onChange={(e) =>
              void save({
                ...settings,
                policy: {
                  ...policy,
                  requireApprovalForDelete: e.target.checked,
                },
              })
            }
          />
          Require approval before delete
        </label>
        <label className="flex items-center gap-2">
          <input
            type="checkbox"
            checked={policy.requireApprovalForWriteOnExisting}
            onChange={(e) =>
              void save({
                ...settings,
                policy: {
                  ...policy,
                  requireApprovalForWriteOnExisting: e.target.checked,
                },
              })
            }
          />
          Require approval before overwriting substantial notes (
          {policy.substantialNoteWordThreshold}+ words)
        </label>
      </section>

      <section className="space-y-3">
        <h2 className="text-[15px] font-medium text-[var(--text-strong)]">
          Context sent to the model
        </h2>
        <label className="flex items-center gap-2">
          <input
            type="checkbox"
            checked={contextDisclosure.includeCoreMemory}
            onChange={(e) =>
              void save({
                ...settings,
                contextDisclosure: {
                  ...contextDisclosure,
                  includeCoreMemory: e.target.checked,
                },
              })
            }
          />
          Include <code className="text-[12px]">_core.md</code> in agent instructions
        </label>
        <label className="flex items-center gap-2">
          <input
            type="checkbox"
            checked={contextDisclosure.showNotesUsedInTurn}
            onChange={(e) =>
              void save({
                ...settings,
                contextDisclosure: {
                  ...contextDisclosure,
                  showNotesUsedInTurn: e.target.checked,
                },
              })
            }
          />
          Show which notes were read or touched this turn
        </label>
      </section>

      <div className="flex items-center gap-3">
        <Button type="button" variant="outline" size="sm" onClick={() => void load()}>
          Reload
        </Button>
        {status === "saved" ? (
          <span className="text-[12px] text-[var(--text-faint)]">Saved</span>
        ) : null}
        {status === "error" ? (
          <span className="text-[12px] text-destructive">Could not save</span>
        ) : null}
      </div>
    </div>
  );
}