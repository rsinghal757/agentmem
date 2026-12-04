/** Short preview string for thread list UI. */
export function previewFromContent(content: string): string {
  return content.trim().slice(0, 120);
}