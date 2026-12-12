/**
 * Strict public HTTPS base-URL validation for BYOK / remote embedding endpoints.
 * Rejects private, loopback, link-local, metadata, and credentialed URLs (SSRF).
 */

export type ValidatePublicHttpsUrlResult =
  | { ok: true; href: string }
  | { ok: false; error: string };

const BLOCKED_HOST_EXACT = new Set([
  "localhost",
  "metadata",
  "metadata.google.internal",
]);

function isIpv4Literal(host: string): boolean {
  const parts = host.split(".");
  if (parts.length !== 4) return false;
  return parts.every((part) => {
    if (!/^\d{1,3}$/.test(part)) return false;
    const n = Number(part);
    return n >= 0 && n <= 255;
  });
}

function ipv4ToInt(host: string): number {
  const [a, b, c, d] = host.split(".").map((p) => Number(p));
  return (((a! << 24) >>> 0) + (b! << 16) + (c! << 8) + d!) >>> 0;
}

function isBlockedIpv4(host: string): boolean {
  const n = ipv4ToInt(host);
  // 0.0.0.0/8
  if (n <= 0x00ff_ffff) return true;
  // 127.0.0.0/8
  if (n >= 0x7f00_0000 && n <= 0x7fff_ffff) return true;
  // 10.0.0.0/8
  if (n >= 0x0a00_0000 && n <= 0x0aff_ffff) return true;
  // 172.16.0.0/12
  if (n >= 0xac10_0000 && n <= 0xac1f_ffff) return true;
  // 192.168.0.0/16
  if (n >= 0xc0a8_0000 && n <= 0xc0a8_ffff) return true;
  // 169.254.0.0/16 link-local / cloud metadata
  if (n >= 0xa9fe_0000 && n <= 0xa9fe_ffff) return true;
  // 100.64.0.0/10 CGNAT
  if (n >= 0x6440_0000 && n <= 0x647f_ffff) return true;
  return false;
}

function stripIpv6Brackets(host: string): string {
  if (host.startsWith("[") && host.endsWith("]")) {
    return host.slice(1, -1);
  }
  return host;
}

function expandIpv6(host: string): string[] | null {
  const lower = host.toLowerCase();
  if (!lower.includes(":")) return null;
  // Reject zone ids
  if (lower.includes("%")) return null;

  let mappedV4: string | null = null;
  let core = lower;
  const lastColon = lower.lastIndexOf(":");
  if (lower.includes(".")) {
    // IPv4-mapped / dotted quad tail
    const dotted = lower.slice(lastColon + 1);
    if (isIpv4Literal(dotted)) {
      mappedV4 = dotted;
      core = lower.slice(0, lastColon);
    }
  }

  const sides = core.split("::");
  if (sides.length > 2) return null;
  const head = sides[0] ? sides[0].split(":").filter(Boolean) : [];
  const tail = sides.length === 2 && sides[1] ? sides[1].split(":").filter(Boolean) : [];
  const missing = 8 - head.length - tail.length - (mappedV4 ? 2 : 0);
  if (sides.length === 2) {
    if (missing < 0) return null;
  } else if (head.length + (mappedV4 ? 2 : 0) !== 8) {
    return null;
  }
  const zeros = sides.length === 2 ? Array.from({ length: missing }, () => "0") : [];
  const hextets = [...head, ...zeros, ...tail];
  if (mappedV4) {
    const n = ipv4ToInt(mappedV4);
    hextets.push(((n >>> 16) & 0xffff).toString(16));
    hextets.push((n & 0xffff).toString(16));
  }
  if (hextets.length !== 8) return null;
  if (!hextets.every((h) => /^[0-9a-f]{1,4}$/i.test(h))) return null;
  return hextets.map((h) => h.toLowerCase().padStart(4, "0"));
}

function isBlockedIpv6(host: string): boolean {
  const hextets = expandIpv6(stripIpv6Brackets(host));
  if (!hextets) {
    // If it looks like IPv6 but failed to parse, reject.
    if (host.includes(":")) return true;
    return false;
  }
  const joined = hextets.join(":");
  // ::1 loopback
  if (joined === "0000:0000:0000:0000:0000:0000:0000:0001") return true;
  // :: / unspecified
  if (joined === "0000:0000:0000:0000:0000:0000:0000:0000") return true;
  // fc00::/7 unique local
  const first = Number.parseInt(hextets[0]!, 16);
  if ((first & 0xfe00) === 0xfc00) return true;
  // fe80::/10 link-local
  if ((first & 0xffc0) === 0xfe80) return true;
  // IPv4-mapped ::ffff:x.x.x.x
  if (
    hextets[0] === "0000" &&
    hextets[1] === "0000" &&
    hextets[2] === "0000" &&
    hextets[3] === "0000" &&
    hextets[4] === "0000" &&
    hextets[5] === "ffff"
  ) {
    const hi = Number.parseInt(hextets[6]!, 16);
    const lo = Number.parseInt(hextets[7]!, 16);
    const v4 = `${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`;
    return isBlockedIpv4(v4);
  }
  return false;
}

function isBlockedHostname(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/\.$/, "");
  if (!host) return true;
  if (BLOCKED_HOST_EXACT.has(host)) return true;
  if (host.endsWith(".localhost") || host.endsWith(".local") || host.endsWith(".internal")) {
    return true;
  }
  if (isIpv4Literal(host)) {
    return isBlockedIpv4(host);
  }
  if (host.includes(":")) {
    return isBlockedIpv6(host);
  }
  // Bracketed IPv6 in URL.hostname is usually without brackets already.
  return isBlockedIpv6(host);
}

/**
 * Validate a BYOK / embedding base URL or endpoint.
 * Requires https:, no credentials, and a public hostname (no private/reserved IPs).
 */
export function validatePublicHttpsUrl(
  raw: string | null | undefined,
): ValidatePublicHttpsUrlResult {
  if (raw == null || typeof raw !== "string" || raw.trim().length === 0) {
    return { ok: false, error: "URL is required." };
  }
  const trimmed = raw.trim();
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { ok: false, error: "URL is malformed." };
  }

  if (parsed.protocol !== "https:") {
    return { ok: false, error: "Only https:// URLs are allowed." };
  }
  if (parsed.username || parsed.password) {
    return { ok: false, error: "URLs must not include credentials." };
  }

  const hostname = parsed.hostname;
  if (isBlockedHostname(hostname)) {
    return { ok: false, error: "URL host is not allowed (private/reserved/internal)." };
  }

  return { ok: true, href: parsed.href };
}

/** @deprecated alias — prefer {@link validatePublicHttpsUrl} */
export const validateByokBaseUrl = validatePublicHttpsUrl;
