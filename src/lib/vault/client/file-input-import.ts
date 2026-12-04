/**
 * Run an import against the files chosen in an `<input type="file">`.
 *
 * The live `FileList` is emptied when `input.value` is reset, so the files are
 * snapshotted synchronously before any await, and the input is reset only in
 * `finally` after the import has completed.
 */
export async function runFileInputImport(
  input: Pick<HTMLInputElement, "files" | "value">,
  handler: (files: File[]) => Promise<void>,
): Promise<void> {
  const files = input.files ? Array.from(input.files) : [];
  try {
    if (files.length > 0) {
      await handler(files);
    }
  } finally {
    input.value = "";
  }
}
