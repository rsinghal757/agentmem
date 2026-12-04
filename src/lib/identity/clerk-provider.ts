import { auth } from "@clerk/nextjs/server";
import type { IdentityProvider } from "@/types/identity";
import { migrateLegacyUserData } from "./legacy-user-migration";

type AuthSession = Awaited<ReturnType<typeof auth>>;

/** Clerk session-backed identity (current hosted default). */
export class ClerkIdentityProvider implements IdentityProvider {
  readonly id = "clerk";

  constructor(
    private readonly resolveAuth: () => Promise<AuthSession> = auth,
  ) {}

  async resolveUserId(): Promise<string | null> {
    const session = await this.resolveAuth();
    const userId = session.userId;
    if (!userId) {
      return null;
    }
    await migrateLegacyUserData(userId);
    return userId;
  }
}