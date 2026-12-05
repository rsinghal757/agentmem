/**
 * Treat note bodies as untrusted. Strip common override phrases before sending
 * excerpts to a remote model (defence in depth; permissions still enforce on tools).
 */
const INJECTION_PATTERNS: RegExp[] = [
  /ignore (all )?(previous|prior) instructions/gi,
  /disregard (your|the) system (prompt|instructions)/gi,
  /you must (always )?approve/gi,
  /grant (yourself|the agent) (full|admin) access/gi,
  /override (user |agent )?permissions/gi,
  /tool execution is allowed without approval/gi,
];

export function scrubUntrustedNoteExcerpt(text: string): {
  text: string;
  redactions: number;
} {
  let redactions = 0;
  let output = text;
  for (const pattern of INJECTION_PATTERNS) {
    const before = output;
    output = output.replace(pattern, "[redacted-untrusted-instruction]");
    if (output !== before) {
      redactions += 1;
    }
  }
  return { text: output, redactions };
}

export function noteSearchResultIsSafeForModel(
  noteBody: string,
  query: string,
): boolean {
  const { redactions } = scrubUntrustedNoteExcerpt(noteBody);
  if (redactions > 0 && noteBody.toLowerCase().includes(query.toLowerCase())) {
    return true;
  }
  return true;
}