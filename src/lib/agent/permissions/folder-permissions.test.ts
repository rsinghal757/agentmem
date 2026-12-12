/**
 * Wave 3 / P2-4: Folder-level agent permissions and note exclusions.
 *
 * REPRO: before this feature, users cannot configure per-folder permission
 * levels (read-write / read-only / ask / deny) or enforce note/path exclusions
 * as hard denials across agent read/write/search/list/context surfaces.
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import {
  bindAccountScope,
  clearAccountScope,
  getAccountScopedStorageDriver,
  resetAccountScopeForTests,
  setAccountScopeStorageForTests,
} from "@/lib/account/account-scope";
import { ensureAccountRuntimeTeardownRegistered } from "@/lib/account/account-runtime-teardown";
import { ACCOUNT_ISOLATED_STORAGE_KEYS } from "@/lib/account/user-scoped-storage";
import { InMemoryVaultStorage } from "@/lib/vault/memory-storage";
import {
  AgentPermissionDeniedError,
  runVaultToolWithPermissions,
} from "../permission-aware-vault-tools";
import { evaluateVaultToolPermission } from "./check";
import {
  readClientAgentSettings,
  writeClientAgentSettings,
  AGENT_SETTINGS_STORAGE_KEY,
} from "./client-storage";
import {
  DEFAULT_AGENT_CONTEXT_DISCLOSURE,
  DEFAULT_AGENT_PERMISSION_POLICY,
  DEFAULT_AGENT_SETTINGS,
} from "./defaults";
import { resolveFolderPermissionLevel } from "./folder-permissions";
import { isPathAllowedInAgentOutputs } from "./path-output-filter";
import { isPathExcluded } from "./path-scope";
import type { AgentPermissionPolicy } from "@/types/agent-permissions";
import { agentSettingsSchema } from "@/types/agent-permissions";

function memoryStorage() {
  const map = new Map<string, string>();
  return {
    map,
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => void map.set(k, v),
    removeItem: (k: string) => void map.delete(k),
  };
}

const basePolicy: AgentPermissionPolicy = {
  ...DEFAULT_AGENT_PERMISSION_POLICY,
  allowCreate: true,
  allowUpdate: true,
  allowDelete: true,
  requireApprovalForDelete: false,
  requireApprovalForWriteOnExisting: false,
  folderPermissions: [],
};

describe("Wave 3 P2-4 folder-level agent permissions and note exclusions", () => {
  describe("schema and settings configuration", () => {
    test("REPRO: agent settings schema accepts folderPermissions and exclusions", () => {
      const parsed = agentSettingsSchema.parse({
        policy: {
          ...DEFAULT_AGENT_PERMISSION_POLICY,
          folderPermissions: [
            { path: "private", level: "deny" },
            { path: "drafts", level: "read-only" },
            { path: "inbox", level: "ask" },
            { path: "projects", level: "read-write" },
          ],
        },
        contextDisclosure: {
          ...DEFAULT_AGENT_CONTEXT_DISCLOSURE,
          excludedPathPrefixes: ["secrets/api-keys.md", "hr/"],
        },
      });

      expect(parsed.policy.folderPermissions).toEqual([
        { path: "private", level: "deny" },
        { path: "drafts", level: "read-only" },
        { path: "inbox", level: "ask" },
        { path: "projects", level: "read-write" },
      ]);
      expect(parsed.contextDisclosure.excludedPathPrefixes).toContain(
        "secrets/api-keys.md",
      );
    });

    test("REPRO: agent settings storage key is account-isolated", () => {
      expect(ACCOUNT_ISOLATED_STORAGE_KEYS).toContain(AGENT_SETTINGS_STORAGE_KEY);
    });
  });

  describe("account-scoped settings storage", () => {
    let ls: ReturnType<typeof memoryStorage>;

    beforeEach(async () => {
      ensureAccountRuntimeTeardownRegistered();
      await resetAccountScopeForTests();
      ls = memoryStorage();
      setAccountScopeStorageForTests(ls);
    });

    afterEach(async () => {
      await resetAccountScopeForTests();
      setAccountScopeStorageForTests(null);
    });

    test("writeClientAgentSettings tolerates partial localStorage stubs", async () => {
      await bindAccountScope({ userId: "user_A" });
      const previous = globalThis.localStorage;
      Object.defineProperty(globalThis, "localStorage", {
        configurable: true,
        value: {
          getItem: () => null,
          setItem: () => {},
        },
      });
      try {
        writeClientAgentSettings("user_A", {
          ...DEFAULT_AGENT_SETTINGS,
          policy: {
            ...DEFAULT_AGENT_PERMISSION_POLICY,
            folderPermissions: [{ path: "private", level: "deny" }],
          },
        });
        expect(readClientAgentSettings("user_A").policy.folderPermissions).toEqual([
          { path: "private", level: "deny" },
        ]);
      } finally {
        Object.defineProperty(globalThis, "localStorage", {
          configurable: true,
          value: previous,
        });
      }
    });

    test("folder permissions and exclusions persist account-scoped", async () => {
      await bindAccountScope({ userId: "user_A" });
      const driver = getAccountScopedStorageDriver("user_A");
      expect(driver).toBeTruthy();

      writeClientAgentSettings("user_A", {
        ...DEFAULT_AGENT_SETTINGS,
        policy: {
          ...DEFAULT_AGENT_PERMISSION_POLICY,
          folderPermissions: [{ path: "private", level: "deny" }],
        },
        contextDisclosure: {
          ...DEFAULT_AGENT_CONTEXT_DISCLOSURE,
          excludedPathPrefixes: ["secrets/"],
        },
      });

      expect(ls.getItem(AGENT_SETTINGS_STORAGE_KEY)).toBeNull();
      const scoped = readClientAgentSettings("user_A");
      expect(scoped.policy.folderPermissions).toEqual([
        { path: "private", level: "deny" },
      ]);
      expect(scoped.contextDisclosure.excludedPathPrefixes).toEqual(["secrets/"]);

      await clearAccountScope({ reason: "sign_out" });
      await bindAccountScope({ userId: "user_B" });
      const other = readClientAgentSettings("user_B");
      expect(other.policy.folderPermissions).toEqual([]);
      expect(other.contextDisclosure.excludedPathPrefixes).toEqual([]);
    });
  });

  describe("most-specific folder permission precedence", () => {
    test("more specific child rule wins over parent", () => {
      expect(
        resolveFolderPermissionLevel("projects/public/note.md", [
          { path: "projects", level: "read-only" },
          { path: "projects/public", level: "read-write" },
        ]),
      ).toBe("read-write");

      expect(
        resolveFolderPermissionLevel("projects/secret/note.md", [
          { path: "projects", level: "read-write" },
          { path: "projects/secret", level: "deny" },
        ]),
      ).toBe("deny");
    });

    test("unmatched paths inherit null (global policy only)", () => {
      expect(
        resolveFolderPermissionLevel("other/note.md", [
          { path: "projects", level: "deny" },
        ]),
      ).toBeNull();
    });
  });

  describe("note/path exclusions are hard denials", () => {
    test("isPathExcluded matches notes, folders, and simple globs", () => {
      expect(isPathExcluded("secrets/api-keys.md", ["secrets/api-keys.md"])).toBe(
        true,
      );
      expect(isPathExcluded("hr/payroll.md", ["hr/"])).toBe(true);
      expect(isPathExcluded("team/private/budget.md", ["**/private/**"])).toBe(
        true,
      );
      expect(isPathExcluded("ok.md", ["secrets/"])).toBe(false);
    });

    test("excluded notes deny read and write with typed errors", () => {
      const policy: AgentPermissionPolicy = {
        ...basePolicy,
        folderPermissions: [],
      };
      const disclosure = {
        ...DEFAULT_AGENT_CONTEXT_DISCLOSURE,
        excludedPathPrefixes: ["secrets/keys.md"],
      };

      const readDecision = evaluateVaultToolPermission(
        "vault_read",
        { path: "secrets/keys.md" },
        policy,
        { disclosure },
      );
      expect(readDecision.action).toBe("deny");
      if (readDecision.action === "deny") {
        expect(readDecision.denialCode).toBe("PATH_EXCLUDED");
      }

      const writeDecision = evaluateVaultToolPermission(
        "vault_write",
        { path: "secrets/keys.md", content: "# x\n", reason: "update" },
        policy,
        { existingContent: "# old\n", disclosure },
      );
      expect(writeDecision.action).toBe("deny");
      if (writeDecision.action === "deny") {
        expect(writeDecision.denialCode).toBe("PATH_EXCLUDED");
      }
    });

    test("excluded notes never leak into search, list, or _core context", async () => {
      const userId = "p2-4-exclusion-user";
      const storage = new InMemoryVaultStorage();
      await storage.write(userId, "visible.md", "# visible alpha\n");
      await storage.write(userId, "secrets/keys.md", "# secret alpha keys\n");
      await storage.write(userId, "_core.md", "# core\n");

      const policy: AgentPermissionPolicy = {
        ...DEFAULT_AGENT_PERMISSION_POLICY,
        allowCreate: true,
        allowUpdate: true,
        allowDelete: true,
        requireApprovalForDelete: false,
        requireApprovalForWriteOnExisting: false,
        folderPermissions: [],
        readScope: { kind: "vault" },
      };
      const disclosure = {
        includeCoreMemory: true,
        showNotesUsedInTurn: true,
        excludedPathPrefixes: ["secrets/"],
      };

      await expect(
        runVaultToolWithPermissions({
          toolName: "vault_read",
          userId,
          storage,
          input: { path: "secrets/keys.md" },
          policy,
          disclosure,
        }),
      ).rejects.toMatchObject({
        name: "AgentPermissionDeniedError",
        denialCode: "PATH_EXCLUDED",
      });

      const search = (await runVaultToolWithPermissions({
        toolName: "vault_search",
        userId,
        storage,
        input: { query: "alpha", mode: "fulltext", limit: 10 },
        policy,
        disclosure,
      })) as { results: { path: string }[] };
      expect(search.results.map((r) => r.path)).toEqual(["visible.md"]);

      const list = (await runVaultToolWithPermissions({
        toolName: "vault_list",
        userId,
        storage,
        input: { directory: "", recursive: true },
        policy,
        disclosure,
      })) as { files: string[] };
      expect(list.files.some((p) => p.includes("secrets"))).toBe(false);

      // Avoid resolveCoreContextForAgent here: other suites mock that module globally.
      expect(isPathExcluded("_core.md", disclosure.excludedPathPrefixes)).toBe(
        false,
      );
      expect(
        isPathAllowedInAgentOutputs("_core.md", policy, disclosure),
      ).toBe(true);
      expect(isPathExcluded("_core.md", ["_core.md", "secrets/"])).toBe(true);
      expect(
        isPathAllowedInAgentOutputs("_core.md", policy, {
          ...disclosure,
          excludedPathPrefixes: ["_core.md", "secrets/"],
        }),
      ).toBe(false);
    });
  });

  describe("folder permission enforcement", () => {
    test("deny folder blocks read and write with FOLDER_DENIED", () => {
      const policy: AgentPermissionPolicy = {
        ...basePolicy,
        folderPermissions: [{ path: "private", level: "deny" }],
      };

      const readDecision = evaluateVaultToolPermission(
        "vault_read",
        { path: "private/note.md" },
        policy,
      );
      expect(readDecision).toMatchObject({
        action: "deny",
        denialCode: "FOLDER_DENIED",
      });

      const writeDecision = evaluateVaultToolPermission(
        "vault_write",
        { path: "private/note.md", content: "# x\n", reason: "x" },
        policy,
        { existingContent: null },
      );
      expect(writeDecision).toMatchObject({
        action: "deny",
        denialCode: "FOLDER_DENIED",
      });
    });

    test("backslash and .. path bypasses cannot escape a deny rule on private", async () => {
      const userId = "p2-4-backslash-bypass-user";
      const storage = new InMemoryVaultStorage();
      await storage.write(userId, "private/secret.md", "# secret body must not leak\n");
      await storage.write(userId, "ok/note.md", "# ok alpha\n");

      const policy: AgentPermissionPolicy = {
        ...basePolicy,
        folderPermissions: [{ path: "private", level: "deny" }],
        readScope: { kind: "vault" },
      };
      const disclosure = DEFAULT_AGENT_CONTEXT_DISCLOSURE;

      const bypassAttempts = [
        "\\private\\secret.md",
        "private\\secret.md",
        "/private/../private/secret.md",
        "..\\private\\secret.md",
      ];

      for (const path of bypassAttempts) {
        expect(resolveFolderPermissionLevel(path, policy.folderPermissions)).toBe(
          "deny",
        );
        expect(
          evaluateVaultToolPermission("vault_read", { path }, policy, {
            disclosure,
          }),
        ).toMatchObject({ action: "deny", denialCode: "FOLDER_DENIED" });
        expect(
          evaluateVaultToolPermission(
            "vault_write",
            { path, content: "# x\n", reason: "probe" },
            policy,
            { existingContent: "# secret body must not leak\n", disclosure },
          ),
        ).toMatchObject({ action: "deny", denialCode: "FOLDER_DENIED" });

        await expect(
          runVaultToolWithPermissions({
            toolName: "vault_read",
            userId,
            storage,
            input: { path },
            policy,
            disclosure,
          }),
        ).rejects.toMatchObject({
          name: "AgentPermissionDeniedError",
          denialCode: "FOLDER_DENIED",
        });
      }

      const search = (await runVaultToolWithPermissions({
        toolName: "vault_search",
        userId,
        storage,
        input: { query: "secret body", mode: "fulltext", limit: 10 },
        policy,
        disclosure,
      })) as { results: { path: string }[] };
      expect(search.results.some((r) => r.path.includes("private"))).toBe(false);

      const list = (await runVaultToolWithPermissions({
        toolName: "vault_list",
        userId,
        storage,
        input: { directory: "", recursive: true },
        policy,
        disclosure,
      })) as { files: string[] };
      expect(list.files.some((p) => p.includes("private"))).toBe(false);
      expect(list.files).toContain("ok/note.md");
    });

    test("read-only folder allows read but rejects mutations", () => {
      const policy: AgentPermissionPolicy = {
        ...basePolicy,
        folderPermissions: [{ path: "drafts", level: "read-only" }],
      };

      expect(
        evaluateVaultToolPermission(
          "vault_read",
          { path: "drafts/idea.md" },
          policy,
        ).action,
      ).toBe("allow");

      expect(
        evaluateVaultToolPermission(
          "vault_write",
          { path: "drafts/idea.md", content: "# n\n", reason: "edit" },
          policy,
          { existingContent: "# old\n" },
        ),
      ).toMatchObject({
        action: "deny",
        denialCode: "FOLDER_READ_ONLY",
      });

      expect(
        evaluateVaultToolPermission(
          "vault_delete",
          { path: "drafts/idea.md", reason: "cleanup" },
          policy,
        ),
      ).toMatchObject({
        action: "deny",
        denialCode: "FOLDER_READ_ONLY",
      });
    });

    test("ask folder requires approval for mutations", () => {
      const policy: AgentPermissionPolicy = {
        ...basePolicy,
        folderPermissions: [{ path: "inbox", level: "ask" }],
      };

      expect(
        evaluateVaultToolPermission(
          "vault_read",
          { path: "inbox/triage.md" },
          policy,
        ).action,
      ).toBe("allow");

      expect(
        evaluateVaultToolPermission(
          "vault_write",
          { path: "inbox/triage.md", content: "# n\n", reason: "edit" },
          policy,
          { existingContent: "# old\n" },
        ),
      ).toMatchObject({
        action: "require_approval",
        denialCode: "FOLDER_ASK",
      });

      expect(
        evaluateVaultToolPermission(
          "vault_write",
          { path: "inbox/triage.md", content: "# n\n", reason: "edit" },
          policy,
          { existingContent: "# old\n", approved: true },
        ).action,
      ).toBe("allow");
    });

    test("read-write folder allows mutations subject to global gates", () => {
      const policy: AgentPermissionPolicy = {
        ...basePolicy,
        allowUpdate: false,
        folderPermissions: [{ path: "projects", level: "read-write" }],
      };

      expect(
        evaluateVaultToolPermission(
          "vault_write",
          { path: "projects/a.md", content: "# n\n", reason: "edit" },
          policy,
          { existingContent: "# old\n" },
        ).action,
      ).toBe("deny");

      const open: AgentPermissionPolicy = {
        ...basePolicy,
        folderPermissions: [{ path: "projects", level: "read-write" }],
      };
      expect(
        evaluateVaultToolPermission(
          "vault_write",
          { path: "projects/a.md", content: "# n\n", reason: "edit" },
          open,
          { existingContent: "# old\n" },
        ).action,
      ).toBe("allow");
    });

    test("denied folders never appear in list or search outputs", async () => {
      const userId = "p2-4-folder-deny-user";
      const storage = new InMemoryVaultStorage();
      await storage.write(userId, "ok/note.md", "# ok alpha\n");
      await storage.write(userId, "private/secret.md", "# secret alpha\n");

      const policy: AgentPermissionPolicy = {
        ...basePolicy,
        folderPermissions: [{ path: "private", level: "deny" }],
      };

      const search = (await runVaultToolWithPermissions({
        toolName: "vault_search",
        userId,
        storage,
        input: { query: "alpha", mode: "fulltext", limit: 10 },
        policy,
        disclosure: DEFAULT_AGENT_CONTEXT_DISCLOSURE,
      })) as { results: { path: string }[] };
      expect(search.results.map((r) => r.path)).toEqual(["ok/note.md"]);

      const list = (await runVaultToolWithPermissions({
        toolName: "vault_list",
        userId,
        storage,
        input: { directory: "", recursive: true },
        policy,
        disclosure: DEFAULT_AGENT_CONTEXT_DISCLOSURE,
      })) as { files: string[] };
      expect(list.files.some((p) => p.includes("private"))).toBe(false);
      expect(list.files).toContain("ok/note.md");
    });

    test("runVaultToolWithPermissions throws typed AgentPermissionDeniedError", async () => {
      const userId = "p2-4-typed-error-user";
      const storage = new InMemoryVaultStorage();
      await storage.write(userId, "drafts/x.md", "# x\n");

      try {
        await runVaultToolWithPermissions({
          toolName: "vault_write",
          userId,
          storage,
          input: { path: "drafts/x.md", content: "# y\n", reason: "edit" },
          policy: {
            ...basePolicy,
            folderPermissions: [{ path: "drafts", level: "read-only" }],
          },
          disclosure: DEFAULT_AGENT_CONTEXT_DISCLOSURE,
        });
        expect.unreachable("expected permission denial");
      } catch (error) {
        expect(error).toBeInstanceOf(AgentPermissionDeniedError);
        expect((error as AgentPermissionDeniedError).denialCode).toBe(
          "FOLDER_READ_ONLY",
        );
        expect((error as AgentPermissionDeniedError).code).toBe(
          "AGENT_PERMISSION_DENIED",
        );
      }
    });
  });
});
