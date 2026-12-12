import { headers } from "next/headers";
import type { IdentityProvider } from "@/types/identity";
import { ACCEPTANCE_USER_HEADER, isAcceptanceE2EEnabled } from "./acceptance-mode";

/**
 * Acceptance-only identity: trusts `x-acceptance-user-id` when ACCEPTANCE_E2E is on.
 * Used so two Playwright profiles can authenticate as their local-guest ids without Clerk.
 */
export class AcceptanceIdentityProvider implements IdentityProvider {
  readonly id = "acceptance-e2e";

  async resolveUserId(): Promise<string | null> {
    if (!isAcceptanceE2EEnabled()) {
      return null;
    }
    const headerStore = await headers();
    const raw = headerStore.get(ACCEPTANCE_USER_HEADER)?.trim();
    if (!raw || raw.length < 3 || raw.length > 200) {
      return null;
    }
    // Allow local-guest:… and stable e2e ids only.
    if (
      !raw.startsWith("local-guest:") &&
      !raw.startsWith("e2e:") &&
      !/^user_[A-Za-z0-9_-]+$/.test(raw)
    ) {
      return null;
    }
    return raw;
  }
}
