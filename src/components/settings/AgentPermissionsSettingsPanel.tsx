"use client";

import { useCallback, useEffect, useState } from "react";
import type {
  AgentFolderPermissionLevel,
  AgentFolderPermissionRule,
  AgentSettings,
} from "@/types/agent-permissions";
import { DEFAULT_AGENT_SETTINGS } from "@/lib/agent/permissions/defaults";
import {
  readClientAgentSettings,
  writeClientAgentSettings,
} from "@/lib/agent/permissions/client-storage";
import { notifyAgentSettingsChanged } from "@/lib/agent/permissions/agent-settings-events";
import { agentSettingsSwrKey } from "@/hooks/useAgentSettings";
import { isAccountlessLocalGuestUserId } from "@/lib/account/local-guest-identity";
import { mutate } from "swr";
import { useVaultMode } from "@/components/workspace/VaultModeProvider";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";

const FOLDER_LEVELS: { value: AgentFolderPermissionLevel; label: string }[] = [
  { value: "read-write", label: "Read & write" },
  { value: "read-only", label: "Read only" },
  { value: "ask", label: "Ask before changes" },
  { value: "deny", label: "No access" },
];

function normalizeRulePath(path: string): string {
  return path.trim().replace(/^\/+/, "").replace(/\/+$/, "");
}

export function AgentPermissionsSettingsPanel() {
  const { mode: vaultMode, userId } = useVaultMode();
  const [settings, setSettings] = useState<AgentSettings>({
    ...DEFAULT_AGENT_SETTINGS,
  });
  const [status, setStatus] = useState<"idle" | "saving" | "saved" | "error">(
    "idle",
  );
  const [folderPathDraft, setFolderPathDraft] = useState("");
  const [folderLevelDraft, setFolderLevelDraft] =
    useState<AgentFolderPermissionLevel>("read-only");
  const [exclusionDraft, setExclusionDraft] = useState("");

  const load = useCallback(async () => {
    if (
      userId &&
      (vaultMode === "local" || isAccountlessLocalGuestUserId(userId))
    ) {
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
      if (
        userId &&
        (vaultMode === "local" || isAccountlessLocalGuestUserId(userId))
      ) {
        // Local / guest settings are authoritative on-device — do not round-trip
        // a hosted PATCH (guests are rejected by requireHostedUserId).
        writeClientAgentSettings(userId, next);
        notifyAgentSettingsChanged(userId);
        void mutate(agentSettingsSwrKey(userId));
        setStatus("saved");
        return;
      }
      const { acceptanceFetch } = await import("@/lib/acceptance/acceptance-fetch");
      const res = await acceptanceFetch(
        "/api/settings/agent-permissions",
        {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(next),
        },
        userId,
      );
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
  const folderPermissions = policy.folderPermissions ?? [];
  const exclusions = contextDisclosure.excludedPathPrefixes ?? [];

  function upsertFolderRule(rule: AgentFolderPermissionRule) {
    const path = normalizeRulePath(rule.path);
    if (!path) return;
    const nextRules = [
      ...folderPermissions.filter(
        (existing) => normalizeRulePath(existing.path) !== path,
      ),
      { path, level: rule.level },
    ].sort((a, b) => a.path.localeCompare(b.path));
    void save({
      ...settings,
      policy: { ...policy, folderPermissions: nextRules },
    });
    setFolderPathDraft("");
    setFolderLevelDraft("read-only");
  }

  function removeFolderRule(path: string) {
    const normalized = normalizeRulePath(path);
    void save({
      ...settings,
      policy: {
        ...policy,
        folderPermissions: folderPermissions.filter(
          (rule) => normalizeRulePath(rule.path) !== normalized,
        ),
      },
    });
  }

  function addExclusion(raw: string) {
    const path = raw.trim().replace(/^\/+/, "");
    if (!path) return;
    if (exclusions.includes(path)) {
      setExclusionDraft("");
      return;
    }
    void save({
      ...settings,
      contextDisclosure: {
        ...contextDisclosure,
        excludedPathPrefixes: [...exclusions, path],
      },
    });
    setExclusionDraft("");
  }

  function removeExclusion(path: string) {
    void save({
      ...settings,
      contextDisclosure: {
        ...contextDisclosure,
        excludedPathPrefixes: exclusions.filter((entry) => entry !== path),
      },
    });
  }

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
        <div>
          <h2 className="text-[15px] font-medium text-[var(--text-strong)]">
            Folder permissions
          </h2>
          <p className="mt-1 text-[12px] text-[var(--text-faint)]">
            Most-specific folder path wins. Use this to keep private areas
            read-only, approval-gated, or fully blocked for the agent.
          </p>
        </div>

        {folderPermissions.length === 0 ? (
          <p className="text-[12px] text-[var(--text-faint)]">
            No folder rules yet. The agent follows the global vault access
            settings above.
          </p>
        ) : (
          <ul className="space-y-2">
            {folderPermissions.map((rule) => (
              <li
                key={rule.path}
                className="flex flex-wrap items-center gap-2 border-b border-[var(--border-subtle)] pb-2"
              >
                <code className="min-w-[10rem] flex-1 text-[12px]">{rule.path}</code>
                <select
                  className="rounded border border-[var(--border-subtle)] bg-transparent px-2 py-1 text-[12px]"
                  value={rule.level}
                  onChange={(e) =>
                    upsertFolderRule({
                      path: rule.path,
                      level: e.target.value as AgentFolderPermissionLevel,
                    })
                  }
                  aria-label={`Permission level for ${rule.path}`}
                >
                  {FOLDER_LEVELS.map((level) => (
                    <option key={level.value} value={level.value}>
                      {level.label}
                    </option>
                  ))}
                </select>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => removeFolderRule(rule.path)}
                >
                  Remove
                </Button>
              </li>
            ))}
          </ul>
        )}

        <div className="flex flex-wrap items-end gap-2">
          <label className="min-w-[12rem] flex-1 space-y-1">
            <span className="text-[12px] text-[var(--text-faint)]">Folder path</span>
            <Input
              value={folderPathDraft}
              onChange={(e) => setFolderPathDraft(e.target.value)}
              placeholder="e.g. private/hr"
              aria-label="Folder path for agent permission"
            />
          </label>
          <label className="space-y-1">
            <span className="text-[12px] text-[var(--text-faint)]">Level</span>
            <select
              className="block rounded border border-[var(--border-subtle)] bg-transparent px-2 py-2 text-[12px]"
              value={folderLevelDraft}
              onChange={(e) =>
                setFolderLevelDraft(e.target.value as AgentFolderPermissionLevel)
              }
              aria-label="Folder permission level"
            >
              {FOLDER_LEVELS.map((level) => (
                <option key={level.value} value={level.value}>
                  {level.label}
                </option>
              ))}
            </select>
          </label>
          <Button
            type="button"
            size="sm"
            onClick={() =>
              upsertFolderRule({
                path: folderPathDraft,
                level: folderLevelDraft,
              })
            }
            disabled={normalizeRulePath(folderPathDraft).length === 0}
          >
            Add folder rule
          </Button>
        </div>
      </section>

      <section className="space-y-3">
        <div>
          <h2 className="text-[15px] font-medium text-[var(--text-strong)]">
            Note exclusions
          </h2>
          <p className="mt-1 text-[12px] text-[var(--text-faint)]">
            Excluded notes and folders are never read, searched, listed, indexed
            into agent context, or changed. Paths, folder prefixes, and simple
            globs like <code className="text-[11px]">**/private/**</code> are
            supported.
          </p>
        </div>

        {exclusions.length === 0 ? (
          <p className="text-[12px] text-[var(--text-faint)]">
            No exclusions configured.
          </p>
        ) : (
          <ul className="space-y-2">
            {exclusions.map((path) => (
              <li
                key={path}
                className="flex items-center gap-2 border-b border-[var(--border-subtle)] pb-2"
              >
                <code className="flex-1 text-[12px]">{path}</code>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => removeExclusion(path)}
                >
                  Remove
                </Button>
              </li>
            ))}
          </ul>
        )}

        <div className="flex flex-wrap items-end gap-2">
          <label className="min-w-[12rem] flex-1 space-y-1">
            <span className="text-[12px] text-[var(--text-faint)]">
              Path or pattern
            </span>
            <Input
              value={exclusionDraft}
              onChange={(e) => setExclusionDraft(e.target.value)}
              placeholder="e.g. secrets/ or **/private/**"
              aria-label="Excluded note path or pattern"
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  addExclusion(exclusionDraft);
                }
              }}
            />
          </label>
          <Button
            type="button"
            size="sm"
            onClick={() => addExclusion(exclusionDraft)}
            disabled={exclusionDraft.trim().length === 0}
          >
            Add exclusion
          </Button>
        </div>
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
