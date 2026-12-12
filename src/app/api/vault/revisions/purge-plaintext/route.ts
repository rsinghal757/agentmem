import { NextResponse } from "next/server";
import { requireUserId } from "@/lib/auth";
import { getVaultStorage } from "@/lib/vault/storage";
import { getVaultEncryptionSettingsStorage } from "@/lib/vault/encryption-settings-storage";

/** POST — remove revision rows that still hold plaintext markdown (client-sealed first). */
export async function POST(request: Request) {
  const userId = await requireUserId();
  if (!userId) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const body = (await request.json()) as { confirm?: boolean };
  if (body.confirm !== true) {
    return NextResponse.json({ error: "confirm_required" }, { status: 400 });
  }

  const settings = await getVaultEncryptionSettingsStorage().getSettings(userId);
  if (!settings?.atRestEncryptionEnabled) {
    return NextResponse.json({ error: "hosted_encryption_not_enabled" }, { status: 400 });
  }

  const storage = getVaultStorage() as {
    purgePlaintextRevisionsForUser?: (uid: string) => Promise<number>;
  };
  if (typeof storage.purgePlaintextRevisionsForUser !== "function") {
    return NextResponse.json({ error: "purge_not_supported" }, { status: 501 });
  }

  const purged = await storage.purgePlaintextRevisionsForUser(userId);
  return NextResponse.json({ success: true, purged });
}