# 0xMem PR 16 — Onboarding, migration & MVP polish

**Status:** Implemented (`cursor/pr-16-onboarding-migration-mvp-a134`)  
**Depends on:** PR 05 portability (#), PR 11 conflict resolution (#73), PR 14 permissions (#69)

## Objective

Ship a cohesive MVP experience: first-run onboarding, non-destructive hosted→local migration, unified Settings navigation, and workspace status polish — without weakening privacy defaults or breaking Clerk-hosted Railway deployment.

## Onboarding flow

- **Host:** `OnboardingHost` in `WorkspaceShell` (non-blocking modal).
- **State:** `agentmem:onboarding-v1` in `localStorage` (`src/lib/onboarding/onboarding-state.ts`).
- **Steps:** welcome → workspace mode → identity → privacy/sync (opt-in only) → inference/permissions → finish.
- **Dismiss:** `Skip for now` marks `dismissed`; `completed` on finish. Neither nags on reload.
- **Reopen:** Settings → **Setup guide** sets `agentmem:onboarding-reopen`; next workspace load opens the guide.

Mode selection respects `NEXT_PUBLIC_ENABLE_LOCAL_VAULT` (hosted-only when flag off).

## Hosted → local migration

- **Wizard:** `HostedToLocalMigrationWizard` on Settings → Portability.
- **Pipeline:** Clerk-authenticated hosted markdown source → `previewHostedVaultMigration` → `importHostedVaultIntoLocal` (PR 04 resolver).
- **Guarantees:** Server rows are never deleted or overwritten; encrypted hosted notes require unlocked vault session; conflicts use sibling ` (hosted copy)` paths.
- **Portability surface:** Markdown ZIP export, Obsidian ZIP/folder import, and migration wizard share `PortabilityMigrationPanel`.

## Settings architecture

| Route | Sections |
|-------|----------|
| `/settings` | Setup guide, workspace mode, Nostr identity, relays & sync status, encryption, recovery |
| `/settings/inference` | Provider, model, consent |
| `/settings/agent` | Permissions, audit log |
| `/settings/portability` | Export ZIP, local import, hosted→local wizard |

Shared nav: `SettingsNav`.

## Workspace polish

- `WorkspaceStatusChips` — local-first label, vault lock, sync phase, conflict count (relay runtime snapshot).
- Desk empty state links to Settings / import.
- `VaultModeIndicator` links to full portability settings.

## MVP readiness checklist

- [x] First-run onboarding with skip + reopen
- [x] Local vs hosted mode selection in onboarding and Settings
- [x] Opt-in messaging for encryption, relay sync, inference consent
- [x] Hosted→local migration with preview + summary
- [x] Markdown ZIP export / Obsidian import in Settings
- [x] Unified settings navigation across subsystems
- [x] Hosted Clerk path unchanged when local flag off

## Security checklist

- [x] No auto-enable of relay sync or Nostr publish on import
- [x] Migration reads hosted vault only; no server-side decryption requirement beyond existing client unlock
- [x] No deletion of hosted `vault_notes` during migration
- [x] Onboarding copy stresses opt-in privacy and ciphertext on relays

## Tests

- `src/lib/onboarding/onboarding-state.test.ts` — persistence, dismiss, reopen
- `src/lib/onboarding/hosted-migration-pipeline.test.ts` — preview + non-mutating hosted store
- `src/lib/onboarding/mvp-smoke.e2e.test.ts` — onboard, IDB vault, export, import, hosted copy
- `src/components/onboarding/OnboardingDialog.test.tsx` — step render
- `src/components/settings/settings-pages.test.tsx` — nav coverage

## Verification

```bash
CI=true bun test
bun run typecheck
bun run lint
bun run build
bunx drizzle-kit check
```