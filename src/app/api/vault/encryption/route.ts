import { NextResponse } from "next/server";
import { requireHostedUserId } from "@/lib/auth";
import { getVaultEncryptionSettingsStorage } from "@/lib/vault/encryption-settings-storage";

/** GET — server-side ciphertext-only transport flag (no key material). */
export async function GET() {
  const userId = await requireHostedUserId();
  if (!userId) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  const settings = await getVaultEncryptionSettingsStorage().getSettings(userId);
  return NextResponse.json({
    atRestEncryptionEnabled: settings?.atRestEncryptionEnabled ?? false,
    updatedAt: settings?.updatedAt?.toISOString() ?? null,
  });
}

/** PUT — opt-in only; client enables after local wrap is created. */
export async function PUT(request: Request) {
  const userId = await requireHostedUserId();
  if (!userId) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  const body = (await request.json()) as { atRestEncryptionEnabled?: boolean };
  if (typeof body.atRestEncryptionEnabled !== "boolean") {
    return NextResponse.json({ error: "atRestEncryptionEnabled required" }, { status: 400 });
  }
  const storage = getVaultEncryptionSettingsStorage();
  if (body.atRestEncryptionEnabled) {
    const enableResult = await storage.tryEnableAtRestEncryption(userId);
    const settings = await storage.getSettings(userId);
    if (enableResult.status === "persist_failed" || !settings?.atRestEncryptionEnabled) {
      return NextResponse.json(
        { error: "hosted_encryption_enable_failed" },
        { status: 409 },
      );
    }
    return NextResponse.json({
      success: true,
      atRestEncryptionEnabled: true,
    });
  }

  await storage.setAtRestEncryptionEnabled(userId, false);
  const settings = await storage.getSettings(userId);
  if (settings?.atRestEncryptionEnabled === true) {
    return NextResponse.json({ error: "hosted_encryption_disable_failed" }, { status: 409 });
  }
  return NextResponse.json({
    success: true,
    atRestEncryptionEnabled: settings?.atRestEncryptionEnabled ?? false,
  });
}