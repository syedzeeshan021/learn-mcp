/**
 * Webhook callback URL checks.
 *
 * A webhook subscription makes the Worker send an HTTP request to a URL chosen
 * by a client, so the server must refuse anything that could reach the
 * Worker's own network or a local service. The check is deliberately done
 * here rather than trusted to the platform: only https, no embedded
 * credentials, no localhost/local names and no private, loopback, link-local,
 * multicast or otherwise reserved IP literal. Deliveries also pass
 * `redirect: "manual"` so a remote server cannot redirect the Worker to an
 * internal address.
 */

export type WebhookUrlCheck =
  | { ok: true; url: URL }
  | { ok: false; reason: string };

function parseIpv4(hostname: string): number[] | null {
  const parts = hostname.split(".");
  if (parts.length !== 4) return null;
  const octets: number[] = [];
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return null;
    const value = Number(part);
    if (!Number.isInteger(value) || value < 0 || value > 255) return null;
    // Leading zeros are ambiguous (octal in some parsers); reject them.
    if (part.length > 1 && part.startsWith("0")) return null;
    octets.push(value);
  }
  return octets;
}

function isPrivateIpv4(octets: number[]): boolean {
  const [a, b] = octets;
  if (a === 0) return true; // 0.0.0.0/8
  if (a === 10) return true; // 10.0.0.0/8
  if (a === 100 && b !== undefined && b >= 64 && b <= 127) return true; // 100.64.0.0/10
  if (a === 127) return true; // loopback
  if (a === 169 && b === 254) return true; // link-local
  if (a === 172 && b !== undefined && b >= 16 && b <= 31) return true; // 172.16.0.0/12
  if (a === 192 && b === 0) return true; // 192.0.0.0/24 and 192.0.2.0/24
  if (a === 192 && b === 168) return true; // 192.168.0.0/16
  if (a === 198 && (b === 18 || b === 19)) return true; // 198.18.0.0/15
  if (a === 198 && b === 51) return true; // 198.51.100.0/24
  if (a === 203 && b === 0) return true; // 203.0.113.0/24
  if (a !== undefined && a >= 224) return true; // multicast + reserved
  return false;
}

function expandIpv6(hostname: string): string[] | null {
  const lower = hostname.toLowerCase();
  // Strip an IPv4 suffix (::ffff:192.0.2.1 or 2001:db8::192.0.2.1).
  let value = lower;
  let embeddedV4: string | null = null;
  const lastColon = lower.lastIndexOf(":");
  if (lastColon !== -1 && lower.slice(lastColon + 1).includes(".")) {
    embeddedV4 = lower.slice(lastColon + 1);
    value = lower.slice(0, lastColon + 1) + "0:0";
  }
  const halves = value.split("::");
  if (halves.length > 2) return null;
  const left = halves[0] ? halves[0].split(":") : [];
  const right = halves.length === 2 && halves[1] ? halves[1].split(":") : [];
  const missing = 8 - (left.length + right.length) - (embeddedV4 ? 1 : 0);
  if (halves.length === 1 && missing !== 0) return null;
  if (missing < 0) return null;
  const groups = [
    ...left,
    ...(embeddedV4 ? ["0", "0"] : []),
    ...Array.from({ length: Math.max(0, missing) }, () => "0"),
    ...right,
  ];
  if (groups.length !== 8) return null;
  const normalised: string[] = [];
  for (const group of groups) {
    if (!/^[0-9a-f]{1,4}$/.test(group)) return null;
    normalised.push(group.padStart(4, "0"));
  }
  return normalised;
}

function isPrivateIpv6(groups: string[]): boolean {
  const first = parseInt(groups[0] ?? "0", 16);
  const second = parseInt(groups[1] ?? "0", 16);
  // :: (unspecified) and ::1 (loopback).
  if (groups.every((g) => g === "0000")) return true;
  if (
    groups.slice(0, 7).every((g) => g === "0000") &&
    groups[7] === "0001"
  ) {
    return true;
  }
  if ((first & 0xfe00) === 0xfc00) return true; // fc00::/7 unique local
  if ((first & 0xffc0) === 0xfe80) return true; // fe80::/10 link-local
  if ((first & 0xff00) === 0xff00) return true; // multicast
  // IPv4-mapped (::ffff:0:0/96) and IPv4-compatible (::/96) addresses.
  if (
    groups.slice(0, 5).every((g) => g === "0000") &&
    (groups[5] === "0000" || groups[5] === "ffff")
  ) {
    return true;
  }
  // Deprecated site-local fec0::/10 and 6to4 checks are conservative.
  if ((first & 0xffc0) === 0xfec0) return true;
  // Any unspecified-looking first group is not a public unicast address.
  if (first === 0 && second === 0) return true;
  return false;
}

function isLocalHostname(hostname: string): boolean {
  const lower = hostname.toLowerCase().replace(/\.$/, "");
  if (!lower) return true;
  if (lower === "localhost") return true;
  if (
    lower.endsWith(".localhost") ||
    lower.endsWith(".local") ||
    lower.endsWith(".internal") ||
    lower.endsWith(".lan") ||
    lower.endsWith(".home.arpa")
  ) {
    return true;
  }
  // A plain single-label host is a local/intranet name, not a public FQDN.
  if (!lower.includes(".") && !lower.includes(":")) return true;
  return false;
}

/** Validate a webhook URL synchronously before storing or calling it. */
export function validateWebhookUrl(raw: string): WebhookUrlCheck {
  if (typeof raw !== "string" || raw.trim().length === 0) {
    return { ok: false, reason: "Webhook URL is required." };
  }
  if (raw.length > 2048) {
    return { ok: false, reason: "Webhook URL is too long." };
  }

  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    return { ok: false, reason: "Webhook URL is not a valid URL." };
  }

  if (url.protocol !== "https:") {
    return { ok: false, reason: "Webhook URL must use https." };
  }
  if (url.username || url.password) {
    return { ok: false, reason: "Webhook URL must not include credentials." };
  }

  const hostname = url.hostname.toLowerCase();
  if (!hostname) {
    return { ok: false, reason: "Webhook URL has no host." };
  }

  // IPv6 literal arrives wrapped in brackets.
  if (hostname.startsWith("[") && hostname.endsWith("]")) {
    const inner = hostname.slice(1, -1);
    const groups = expandIpv6(inner);
    if (!groups) {
      return { ok: false, reason: "Webhook URL host is not a valid IPv6 address." };
    }
    if (isPrivateIpv6(groups)) {
      return {
        ok: false,
        reason: "Webhook URL must not point to a private or local IPv6 address.",
      };
    }
    return { ok: true, url };
  }

  const ipv4 = parseIpv4(hostname);
  if (ipv4) {
    if (isPrivateIpv4(ipv4)) {
      return {
        ok: false,
        reason: "Webhook URL must not point to a private or local IPv4 address.",
      };
    }
    return { ok: true, url };
  }

  if (isLocalHostname(hostname)) {
    return {
      ok: false,
      reason: "Webhook URL must point to a public host, not a local address.",
    };
  }

  // A hostname that looks like a malformed IP literal should not slip through.
  if (/^[0-9.]+$/.test(hostname) || hostname.includes(":")) {
    return { ok: false, reason: "Webhook URL host is not a public address." };
  }

  return { ok: true, url };
}
