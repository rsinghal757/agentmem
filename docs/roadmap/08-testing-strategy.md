# Testing strategy

## Baseline (Phase 0)

| Command | Result |
|---------|--------|
| `bun run typecheck` | Pass (exit 0) |
| `bun run lint` | Pass (exit 0) |
| `bun test` | 21 pass, 0 fail (2 files) |
| `bun run build` | **Fail** without valid Clerk keys (prerender `/vault/graph`) |

Add `test` script to `package.json` in PR 02. Add CI workflow if missing.

## Pyramid

1. **Unit**: markdown, paths, crypto helpers, revision DAG logic, permission checks.
2. **Contract**: `VaultStorage` + `ChatStorage` implementations share one test suite.
3. **Integration**: IDB adapter with fake IndexedDB; Nostr with local strfry or docker relay (PR 09+).
4. **E2E**: Playwright — offline edit, export, import, agent approval (PR 05+).
5. **Privacy**: Network interception asserts no plaintext note in relay WS frames.

## Priority suites by phase

| Phase | Tests |
|-------|-------|
| 02 | Storage contract; silent-failure regression; regex escape in search |
| 04 | IDB persistence across restart (happy-dom or playwright) |
| 05 | ZIP round-trip; path traversal rejected |
| 06 | Stable ID across rename; revision parent chain |
| 09–11 | Two-device sync harness; conflict branches preserved |
| 12 | Chutes provider mock + optional live key (skipped in CI without secret) |
| 13–14 | Client tool loop; prompt-injection fixture notes |
| 16 | Hosted export golden file |

## Environments

| Env | Secrets | Use |
|-----|---------|-----|
| CI default | None | typecheck, lint, unit, build with Clerk test keys from GH secrets (recommended) |
| Local dev | `.env` | Full stack |
| Live integration | `OPENROUTER_*`, `CHUTES_*`, Clerk | Manual / nightly |

**Never** commit secrets. **Never** upload private user vaults to CI.

## Tooling

- Runner: `bun test` (extend with storage contracts).
- Browser E2E: add Playwright when UI flows stabilize (PR 05).
- Relay tests: document docker image in PR 09.

## Acceptance

MVP scenario (15 steps) in `09-product-requirements.md` becomes automated smoke where feasible; remainder manual checklist for release.

## Open questions

- Clerk publishable key in CI: use Clerk testing instance vs dynamic rendering to skip prerender.
- Coverage targets — propose 80% on `lib/local` and `lib/sync` when introduced.