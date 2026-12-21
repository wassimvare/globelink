// Garde-fou réseau pour les adresses saisies par un administrateur (flux RSS).
// La fonction de collecte tourne sur le Raspberry, à côté de la base, de Kong et
// du réseau Tailscale : une adresse interne ne doit jamais être appelée, même
// via une redirection ou un nom de domaine qui pointe vers une IP privée.

import type { Fetcher } from "./shared.ts";

export type DnsResolver = (hostname: string) => Promise<string[]>;

export class BlockedAddressError extends Error {
  constructor(reason: string) {
    super(`adresse refusée : ${reason}`);
    this.name = "BlockedAddressError";
  }
}

const BLOCKED_SUFFIXES = [
  ".localhost",
  ".local",
  ".internal",
  ".lan",
  ".home",
  ".home.arpa",
  ".corp",
  ".intranet",
  ".ts.net",
];

function ipv4Parts(value: string): number[] | null {
  if (!/^\d{1,3}(\.\d{1,3}){3}$/.test(value)) return null;
  const parts = value.split(".").map(Number);
  return parts.every((part) => part >= 0 && part <= 255) ? parts : null;
}

function isPrivateIpv4(parts: number[]) {
  const [a, b] = parts;
  return (
    a === 0 ||
    a === 10 ||
    a === 127 ||
    (a === 100 && b >= 64 && b <= 127) || // CGNAT, dont Tailscale
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    (a === 192 && b === 0) ||
    (a === 198 && (b === 18 || b === 19)) ||
    a >= 224
  );
}

function isPrivateIpv6(value: string) {
  const ip = value.toLowerCase().replace(/^\[|\]$/g, "");
  if (ip === "::" || ip === "::1") return true;
  const mapped = ip.match(/^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/);
  if (mapped) {
    const parts = ipv4Parts(mapped[1]);
    return !parts || isPrivateIpv4(parts);
  }
  if (/^::ffff:[0-9a-f]{1,4}:[0-9a-f]{1,4}$/.test(ip)) return true;
  return /^f[cd]/.test(ip) || /^fe[89ab]/.test(ip) || /^ff/.test(ip);
}

/** true si l'adresse IP (v4 ou v6) est privée, locale ou réservée. */
export function isPrivateAddress(address: string) {
  const parts = ipv4Parts(address);
  if (parts) return isPrivateIpv4(parts);
  if (address.includes(":")) return isPrivateIpv6(address);
  return false;
}

/** Vérifie le nom d'hôte sans DNS : IP privée, nom local ou nom sans point. */
export function hostnameBlockReason(hostname: string): string | null {
  const host = hostname.toLowerCase().replace(/\.$/, "");
  if (!host) return "hôte vide";
  if (host === "localhost") return "localhost";
  if (BLOCKED_SUFFIXES.some((suffix) => host.endsWith(suffix))) return "nom de réseau local";
  if (host.startsWith("[") || host.includes(":")) {
    return isPrivateIpv6(host) ? "IPv6 privée" : null;
  }
  if (ipv4Parts(host)) return isPrivateAddress(host) ? "IPv4 privée" : null;
  if (/^\d+$/.test(host) || /^0x/i.test(host)) return "adresse IP encodée";
  if (!host.includes(".")) return "nom sans domaine (service interne)";
  return null;
}

/** Résolution DNS de l'environnement Deno, si elle est disponible. */
export function defaultDnsResolver(): DnsResolver | null {
  const deno = (globalThis as { Deno?: { resolveDns?: unknown } }).Deno;
  if (!deno || typeof deno.resolveDns !== "function") return null;
  const resolveDns = deno.resolveDns as (host: string, type: "A" | "AAAA") => Promise<string[]>;
  return async (hostname) => {
    const results = await Promise.allSettled([
      resolveDns(hostname, "A"),
      resolveDns(hostname, "AAAA"),
    ]);
    return results.flatMap((result) => (result.status === "fulfilled" ? result.value : []));
  };
}

export async function assertPublicHttpsUrl(rawUrl: string, resolver: DnsResolver | null) {
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    throw new BlockedAddressError("URL invalide");
  }
  if (url.protocol !== "https:") throw new BlockedAddressError("HTTPS obligatoire");
  if (url.username || url.password) throw new BlockedAddressError("identifiants dans l'URL");
  if (url.port && url.port !== "443") throw new BlockedAddressError("port non standard");
  const reason = hostnameBlockReason(url.hostname);
  if (reason) throw new BlockedAddressError(reason);
  if (resolver) {
    let addresses: string[];
    try {
      addresses = await resolver(url.hostname);
    } catch {
      throw new BlockedAddressError("nom de domaine introuvable");
    }
    if (!addresses.length) throw new BlockedAddressError("nom de domaine introuvable");
    if (addresses.some(isPrivateAddress))
      throw new BlockedAddressError("le domaine pointe vers une adresse privée");
  }
  return url;
}

/**
 * Fetcher qui refuse les adresses internes et suit lui-même au plus
 * `maxRedirects` redirections, en revérifiant chaque destination.
 */
export function guardedFetcher(
  fetcher: Fetcher,
  options: { resolver?: DnsResolver | null; maxRedirects?: number } = {},
): Fetcher {
  const resolver = options.resolver === undefined ? defaultDnsResolver() : options.resolver;
  const maxRedirects = options.maxRedirects ?? 3;
  return async (url, init) => {
    let current = url;
    for (let hop = 0; hop <= maxRedirects; hop += 1) {
      await assertPublicHttpsUrl(current, resolver);
      const response = await fetcher(current, { ...init, redirect: "manual" });
      const location = response.headers.get("location");
      if (response.status >= 300 && response.status < 400 && location) {
        await response.body?.cancel().catch(() => undefined);
        current = new URL(location, current).toString();
        continue;
      }
      return response;
    }
    throw new BlockedAddressError("trop de redirections");
  };
}

/** Lit le corps en flux et s'arrête dès que la taille maximale est dépassée. */
export async function readTextCapped(response: Response, maxBytes: number): Promise<string> {
  const declared = Number(response.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > maxBytes) {
    await response.body?.cancel().catch(() => undefined);
    throw new Error("réponse trop volumineuse");
  }
  if (!response.body) return "";
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let received = 0;
  let text = "";
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    received += value.byteLength;
    if (received > maxBytes) {
      await reader.cancel().catch(() => undefined);
      throw new Error("réponse trop volumineuse");
    }
    text += decoder.decode(value, { stream: true });
  }
  return text + decoder.decode();
}
