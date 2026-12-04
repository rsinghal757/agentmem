/** Read-only access to markdown files in a vault (hosted API or local storage). */
export type VaultMarkdownSource = {
  listMarkdownPaths: () => Promise<string[]>;
  readContent: (path: string) => Promise<string | null>;
};