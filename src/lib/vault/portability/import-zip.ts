import { strFromU8, unzipSync, type Unzipped } from "fflate";
import type { VaultStorage } from "@/types/vault";
import {
  importMarkdownIntoVault,
  type ImportMarkdownResult,
  type MarkdownImportEntry,
} from "@/lib/vault/client/import-markdown";
import {
  VAULT_IMPORT_MAX_FILE_BYTES,
  VAULT_IMPORT_MAX_FILES,
  VAULT_IMPORT_MAX_TOTAL_BYTES,
} from "./limits";
import {
  isZipDirectoryEntry,
  shouldIgnoreImportArchiveEntry,
  validateImportEntryPath,
} from "./safe-path";

export class VaultImportValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "VaultImportValidationError";
  }
}

export type ZipEntryHeader = {
  name: string;
  originalSize: number;
};

type ZipImportFilterState = {
  markdownCount: number;
  totalOriginalSize: number;
};

export function createZipImportEntryFilter(state: ZipImportFilterState = {
  markdownCount: 0,
  totalOriginalSize: 0,
}) {
  return function filterZipEntryForImport(file: ZipEntryHeader): boolean {
    const rawPath = file.name;

    if (isZipDirectoryEntry(rawPath)) {
      return false;
    }

    if (shouldIgnoreImportArchiveEntry(rawPath)) {
      return false;
    }

    const validated = validateImportEntryPath(rawPath);
    if (!validated.ok) {
      if (validated.reason === "not_markdown" && !rawPath.endsWith(".md")) {
        return false;
      }
      throw new VaultImportValidationError(
        `Unsafe import path rejected: ${rawPath} (${validated.reason}).`,
      );
    }

    if (file.originalSize > VAULT_IMPORT_MAX_FILE_BYTES) {
      throw new VaultImportValidationError(
        `File exceeds size limit (${VAULT_IMPORT_MAX_FILE_BYTES} bytes): ${rawPath}`,
      );
    }

    const nextCount = state.markdownCount + 1;
    if (nextCount > VAULT_IMPORT_MAX_FILES) {
      throw new VaultImportValidationError(
        `Import exceeds file count limit (${VAULT_IMPORT_MAX_FILES}).`,
      );
    }

    const nextTotal = state.totalOriginalSize + file.originalSize;
    if (nextTotal > VAULT_IMPORT_MAX_TOTAL_BYTES) {
      throw new VaultImportValidationError(
        `Import exceeds total size limit (${VAULT_IMPORT_MAX_TOTAL_BYTES} bytes).`,
      );
    }

    state.markdownCount = nextCount;
    state.totalOriginalSize = nextTotal;
    return true;
  };
}

export function unzipMarkdownArchive(zipBytes: Uint8Array): Unzipped {
  const filter = createZipImportEntryFilter();
  return unzipSync(zipBytes, { filter });
}

export async function importMarkdownZipIntoVault(
  userId: string,
  storage: VaultStorage,
  zipBytes: Uint8Array,
): Promise<ImportMarkdownResult> {
  const entries = unzipMarkdownArchive(zipBytes);
  const markdownEntries = collectDecompressedMarkdownEntries(entries);
  return importMarkdownIntoVault(userId, storage, markdownEntries);
}

function collectDecompressedMarkdownEntries(archive: Unzipped): MarkdownImportEntry[] {
  const markdownEntries: MarkdownImportEntry[] = [];

  for (const rawPath of Object.keys(archive)) {
    const validated = validateImportEntryPath(rawPath);
    if (!validated.ok) {
      continue;
    }
    markdownEntries.push({
      path: validated.vaultPath,
      content: strFromU8(archive[rawPath]),
    });
  }

  return markdownEntries;
}

export async function importMarkdownFolderIntoVault(
  userId: string,
  storage: VaultStorage,
  files: ArrayLike<File>,
): Promise<ImportMarkdownResult> {
  const entries = await collectFolderMarkdownEntries(files);
  return importMarkdownIntoVault(userId, storage, entries);
}

async function collectFolderMarkdownEntries(files: ArrayLike<File>): Promise<MarkdownImportEntry[]> {
  let totalBytes = 0;
  const markdownEntries: MarkdownImportEntry[] = [];

  for (let index = 0; index < files.length; index += 1) {
    const file = files[index];
    if (!file) {
      continue;
    }

    const relativePath = file.webkitRelativePath || file.name;
    if (isZipDirectoryEntry(relativePath) || shouldIgnoreImportArchiveEntry(relativePath)) {
      continue;
    }

    const validated = validateImportEntryPath(relativePath);
    if (!validated.ok) {
      if (validated.reason === "not_markdown") {
        continue;
      }
      throw new VaultImportValidationError(
        `Unsafe import path rejected: ${relativePath} (${validated.reason}).`,
      );
    }

    if (file.size > VAULT_IMPORT_MAX_FILE_BYTES) {
      throw new VaultImportValidationError(
        `File exceeds size limit (${VAULT_IMPORT_MAX_FILE_BYTES} bytes): ${relativePath}`,
      );
    }

    totalBytes += file.size;
    if (totalBytes > VAULT_IMPORT_MAX_TOTAL_BYTES) {
      throw new VaultImportValidationError(
        `Import exceeds total size limit (${VAULT_IMPORT_MAX_TOTAL_BYTES} bytes).`,
      );
    }

    const content = await file.text();
    markdownEntries.push({ path: validated.vaultPath, content });

    if (markdownEntries.length > VAULT_IMPORT_MAX_FILES) {
      throw new VaultImportValidationError(
        `Import exceeds file count limit (${VAULT_IMPORT_MAX_FILES}).`,
      );
    }
  }

  return markdownEntries;
}