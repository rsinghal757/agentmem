import type { VaultStorage } from "@/types/vault";
import { isEncryptedNoteEnvelope } from "@/lib/crypto/note-envelope";
import { getVaultEncryptionSettingsStorage } from "@/lib/vault/encryption-settings-storage";
import {
  HostedPlaintextVaultWriteError,
  VaultEncryptedPlaintextOverwriteError,
  VaultServerEncryptedNoteError,
} from "./vault-encryption-errors";

/**
 * Server-side vault storage guard for a single user. Enforces hosted ciphertext
 * policy on writes and refuses to expose encrypted bodies to server agents/tools.
 */
export class EncryptionPolicyVaultStorage implements VaultStorage {
  constructor(
    private readonly inner: VaultStorage,
    private readonly userId: string,
  ) {}

  private async ciphertextRequired(): Promise<boolean> {
    const settings = await getVaultEncryptionSettingsStorage().getSettings(this.userId);
    return settings?.atRestEncryptionEnabled ?? false;
  }

  private assertUser(userId: string): void {
    if (userId !== this.userId) {
      throw new Error("vault_user_scope_mismatch");
    }
  }

  async assertWriteAllowed(path: string, content: string): Promise<void> {
    const existing = await this.inner.read(this.userId, path);
    if (existing && isEncryptedNoteEnvelope(existing) && !isEncryptedNoteEnvelope(content)) {
      throw new VaultEncryptedPlaintextOverwriteError();
    }
    if ((await this.ciphertextRequired()) && !isEncryptedNoteEnvelope(content)) {
      throw new HostedPlaintextVaultWriteError();
    }
  }

  async read(userId: string, filePath: string): Promise<string | null> {
    this.assertUser(userId);
    const content = await this.inner.read(userId, filePath);
    if (content && isEncryptedNoteEnvelope(content)) {
      throw new VaultServerEncryptedNoteError();
    }
    return content;
  }

  /** Raw ciphertext read for HTTP responses that decrypt client-side. */
  async readCiphertext(userId: string, filePath: string): Promise<string | null> {
    this.assertUser(userId);
    return this.inner.read(userId, filePath);
  }

  async write(userId: string, filePath: string, content: string): Promise<void> {
    this.assertUser(userId);
    await this.assertWriteAllowed(filePath, content);
    await this.inner.write(userId, filePath, content);
  }

  async delete(userId: string, filePath: string): Promise<void> {
    this.assertUser(userId);
    await this.inner.delete(userId, filePath);
  }

  async list(userId: string, directory: string, recursive: boolean): Promise<string[]> {
    this.assertUser(userId);
    return this.inner.list(userId, directory, recursive);
  }

  async exists(userId: string, filePath: string): Promise<boolean> {
    this.assertUser(userId);
    return this.inner.exists(userId, filePath);
  }
}
