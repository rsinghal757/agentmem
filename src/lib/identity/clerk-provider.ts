import { auth } from "@clerk/nextjs/server";
import type { IdentityProvider } from "@/types/identity";
import { migrateLegacyUserData as defaultMigrateLegacyUserData } from "./legacy-user-migration";

type AuthSession = Awaited<ReturnType<typeof auth>>;

export type MigrateLegacyUserDataFn = (targetUserId: string) => Promise<void>;

export interface ClerkIdentityProviderOptions {
  resolveAuth?: () => Promise<AuthSession>;
  migrateLegacyUserData?: MigrateLegacyUserDataFn;
}

/** Clerk session-backed identity (current hosted default). */
export class ClerkIdentityProvider implements IdentityProvider {
  readonly id = "clerk";

  private readonly resolveAuth: () => Promise<AuthSession>;
  private readonly migrateLegacyUserData: MigrateLegacyUserDataFn;

  constructor(options: ClerkIdentityProviderOptions = {}) {
    this.resolveAuth = options.resolveAuth ?? auth;
    this.migrateLegacyUserData =
      options.migrateLegacyUserData ?? defaultMigrateLegacyUserData;
  }

  async resolveUserId(): Promise<string | null> {
    const session = await this.resolveAuth();
    const userId = session.userId;
    if (!userId) {
      return null;
    }
    await this.migrateLegacyUserData(userId);
    return userId;
  }
}