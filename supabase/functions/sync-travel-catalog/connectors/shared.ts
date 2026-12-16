// Outils communs aux connecteurs de sources ouvertes : requêtes polies
// (User-Agent identifiable, délais, Retry-After), normalisation et
// déduplication. Aucun accès à Deno ici : le module est testé sous Node.

export type CatalogKind = "activity" | "restaurant" | "hotel" | "deal";

export type Area = {
  id: string;
  city: string;
  country: string;
  country_code: string | null;
  iata_code: string | null;
  latitude: number;
  longitude: number;
  radius_m: number;
};

export type CatalogRow = {
  provider: string;
  external_id: string;
  kind: CatalogKind;
  slug: string;
  title: string;
  description: string | null;
  category: string | null;
  city: string | null;
  country: string | null;
  country_code: string | null;
  latitude: number | null;
  longitude: number | null;
  image_url: string | null;
  source_url: string;
  booking_url: string | null;
  price_amount: number | null;
  currency: string | null;
  price_text: string | null;
  rating: number | null;
  reviews_count: number;
  opening_hours: string | null;
  tags: Record<string, unknown>;
  area_id: string | null;
  fetched_at: string;
  valid_until: string | null;
  published: boolean;
  admin_hidden: boolean;
};

export type Fetcher = (url: string, init?: RequestInit) => Promise<Response>;

/** User-Agent identifiable exigé par Wikimedia, Overpass et MET Norway. */
export function catalogUserAgent(contact?: string | null) {
  const target = cleanText(contact, 160) || "https://github.com/wassimvare/globelink";
  return `GlobeLinkCatalogBot/1.0 (+${target})`;
}

export function cleanText(value: unknown, max = 500): string {
  return (
    String(value ?? "")
      .normalize("NFKC")
      // eslint-disable-next-line no-control-regex -- caractères de contrôle retirés volontairement
      .replace(/[\u0000-\u001F\u007F]/g, " ")
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, max)
  );
}

export function safeHttps(value: unknown): string | null {
  try {
    const url = new URL(String(value ?? "").trim());
    if (url.protocol !== "https:" || url.username || url.password) return null;
    return url.toString().slice(0, 1500);
  } catch {
    return null;
  }
}

/** Accepte aussi « www.exemple.org » (fréquent dans Wikivoyage et OSM). */
export function websiteUrl(value: unknown): string | null {
  const raw = cleanText(value, 1500);
  if (!raw) return null;
  if (/^https:\/\//i.test(raw)) return safeHttps(raw);
  if (/^http:\/\//i.test(raw)) return safeHttps(raw.replace(/^http:/i, "https:"));
  if (/^www\.|^[a-z0-9-]+(\.[a-z0-9-]+)+(\/|$)/i.test(raw)) return safeHttps(`https://${raw}`);
  return null;
}

export function slugify(value: string): string {
  return (
    value
      .normalize("NFD")
      .replace(/[̀-ͯ]/g, "")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 120) || "lieu"
  );
}

export function numberOrNull(value: unknown): number | null {
  if (value === null || value === undefined || value === "") return null;
  const parsed = Number(String(value).replace(",", "."));
  return Number.isFinite(parsed) ? parsed : null;
}

export function validCoordinates(latitude: number | null, longitude: number | null) {
  return (
    latitude !== null &&
    longitude !== null &&
    Math.abs(latitude) <= 90 &&
    Math.abs(longitude) <= 180 &&
    !(Math.abs(latitude) < 0.0001 && Math.abs(longitude) < 0.0001)
  );
}

export function addDaysIso(days: number, from = new Date()) {
  return new Date(from.getTime() + days * 86_400_000).toISOString();
}

export function delay(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export class SourceHttpError extends Error {
  constructor(
    readonly host: string,
    readonly status: number,
  ) {
    super(`${host} ${status}`);
  }
}

/**
 * Requête polie : User-Agent identifiable, délai maximal, et un seul nouvel
 * essai si le service demande d'attendre (429/503 avec Retry-After ≤ 30 s).
 */
export async function politeFetch(
  fetcher: Fetcher,
  url: string,
  options: {
    userAgent: string;
    init?: RequestInit;
    timeoutMs?: number;
    accept?: string;
    sleep?: (ms: number) => Promise<unknown>;
  },
): Promise<Response> {
  const host = new URL(url).hostname;
  const sleep = options.sleep ?? delay;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), options.timeoutMs ?? 20_000);
    try {
      const headers = new Headers(options.init?.headers);
      headers.set("User-Agent", options.userAgent);
      if (options.accept) headers.set("Accept", options.accept);
      const response = await fetcher(url, { ...options.init, headers, signal: controller.signal });
      if (response.ok || response.status === 304) return response;
      if ((response.status === 429 || response.status === 503) && attempt === 0) {
        const retryAfter = Number(response.headers.get("retry-after"));
        if (Number.isFinite(retryAfter) && retryAfter > 0 && retryAfter <= 30) {
          await sleep(retryAfter * 1000);
          continue;
        }
      }
      throw new SourceHttpError(host, response.status);
    } finally {
      clearTimeout(timer);
    }
  }
  throw new SourceHttpError(host, 429);
}

export function normalizeName(value: string) {
  return value
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

function bigrams(value: string) {
  const text = ` ${normalizeName(value)} `;
  const grams = new Set<string>();
  for (let index = 0; index < text.length - 1; index += 1) grams.add(text.slice(index, index + 2));
  return grams;
}

/** Similarité de Dice sur les bigrammes (0 à 1). */
export function nameSimilarity(a: string, b: string) {
  const left = bigrams(a);
  const right = bigrams(b);
  if (!left.size || !right.size) return 0;
  let shared = 0;
  for (const gram of left) if (right.has(gram)) shared += 1;
  return (2 * shared) / (left.size + right.size);
}

export function haversineKm(a: { lat: number; lng: number }, b: { lat: number; lng: number }) {
  const toRad = Math.PI / 180;
  const dLat = (b.lat - a.lat) * toRad;
  const dLng = (b.lng - a.lng) * toRad;
  const s =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(a.lat * toRad) * Math.cos(b.lat * toRad) * Math.sin(dLng / 2) ** 2;
  return 2 * 6371 * Math.asin(Math.min(1, Math.sqrt(s)));
}

export type ExistingItem = {
  id?: string;
  provider: string;
  external_id: string;
  kind: CatalogKind;
  title: string;
  latitude: number | null;
  longitude: number | null;
  tags?: Record<string, unknown> | null;
};

/**
 * Doublon : même identifiant source, même élément Wikidata, ou nom proche
 * (≥ 0,8) à moins de 150 m. Sans coordonnées, il faut un nom quasi identique.
 */
export function findDuplicate(
  candidate: Pick<
    CatalogRow,
    "provider" | "external_id" | "kind" | "title" | "latitude" | "longitude" | "tags"
  >,
  existing: ExistingItem[],
): ExistingItem | null {
  const wikidata = String(candidate.tags?.wikidata ?? "");
  for (const item of existing) {
    if (item.provider === candidate.provider && item.external_id === candidate.external_id)
      continue;
    if (wikidata && String(item.tags?.wikidata ?? "") === wikidata) return item;
  }
  for (const item of existing) {
    if (item.provider === candidate.provider && item.external_id === candidate.external_id)
      continue;
    if (item.kind !== candidate.kind) continue;
    const similarity = nameSimilarity(item.title, candidate.title);
    const bothLocated =
      validCoordinates(item.latitude, item.longitude) &&
      validCoordinates(candidate.latitude, candidate.longitude);
    if (bothLocated) {
      const distance = haversineKm(
        { lat: item.latitude as number, lng: item.longitude as number },
        { lat: candidate.latitude as number, lng: candidate.longitude as number },
      );
      if (distance <= 0.15 && similarity >= 0.8) return item;
    } else if (similarity >= 0.95) {
      return item;
    }
  }
  return null;
}

export function blockKey(row: Pick<CatalogRow, "provider" | "external_id">) {
  return `${row.provider}:${row.external_id}`;
}
