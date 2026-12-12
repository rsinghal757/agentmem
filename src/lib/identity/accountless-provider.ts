import { headers } from "next/headers";
import type { IdentityProvider } from "@/types/identity";
import { isClerkConfigured } from "@/lib/clerk/is-clerk-configured";
import { isAcceptanceE2EEnabled } from "@/lib/acceptance/acceptance-mode";
import {
  ACCOUNTLESS_USER_HEADER,
  parseAccountlessUserIdHeader,
} from "./accountless-shared";

export {
  ACCOUNTLESS_USER_HEADER,
  parseAccountlessUserIdHeader,
} from "./accountless-shared";

/**
 * Accountless production identity: trusts `x-agentmem-local-user-id` when Clerk
 * keys are absent. Never active when Clerk is configured or ACCEPTANCE_E2E is on
 * (acceptance has its own provider).
 *
 * Server-only — imports `next/headers`. Client code must import header helpers
 * from `accountless-shared` instead.
 */
export class AccountlessIdentityProvider implements IdentityProvider {
  readonly id = "accountless-local";

  async resolveUserId(): Promise<string | null> {
    if (isClerkConfigured() || isAcceptanceE2EEnabled()) {
      return null;
    }
    const headerStore = await headers();
    const raw = headerStore.get(ACCOUNTLESS_USER_HEADER);
    return parseAccountlessUserIdHeader(raw);
  }
}
