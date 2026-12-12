import { auth } from "@clerk/nextjs/server";
import type { IdentityProvider } from "@/types/identity";
import { isClerkSecretKeyConfigured } from "@/lib/clerk/is-clerk-configured";
import { migrateLegacyUserData as defaultMigrateLegacyUserData } from "./legacy-user-migration";

type AuthSession = Awaited<ReturnType<typeof auth>>;

export type MigrateLegacyUserDataFn = (targetUserId: string) => Promise<void>;

export interface ClerkIdentityProviderOptions {
  resolveAuth?: () => Promise<AuthSession>;
  migrateLegacyUserData?: MigrateLegacyUserDataFn;
  /**
   * Override Clerk-secret presence check (tests). Defaults to
   * {@link isClerkSecretKeyConfigured}.
   */
  isSecretConfigured?: () => boolean;
}

/** Clerk session-backed identity (current hosted default). */
export class ClerkIdentityProvider implements IdentityProvider {
  readonly id = "clerk";

  private readonly resolveAuth: () => Promise<AuthSession>;
  private readonly migrateLegacyUserData: MigrateLegacyUserDataFn;
  private readonly isSecretConfigured: () => boolean;

  constructor(options: ClerkIdentityProviderOptions = {}) {
    this.resolveAuth = options.resolveAuth ?? auth;
    this.migrateLegacyUserData =
      options.migrateLegacyUserData ?? defaultMigrateLegacyUserData;
    this.isSecretConfigured =
      options.isSecretConfigured ?? isClerkSecretKeyConfigured;
  }

  async resolveUserId(): Promise<string | null> {
    // Accountless / keyless production: never call Clerk auth() without a
    // secret — that path throws and surfaces as HTTP 500 on API routes.
    if (!this.isSecretConfigured()) {
      return null;
    }
    try {
      const session = await this.resolveAuth();
      const userId = session.userId;
      if (!userId) {
        return null;
      }
      await this.migrateLegacyUserData(userId);
      return userId;
    } catch {
      // Missing middleware / misconfigured Clerk must not 500 the process.
      return null;
    }
  }
}