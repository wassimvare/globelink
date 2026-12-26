/**
 * Résolution de photos de lieux limitée à Wikimedia Commons.
 *
 * GlobeLink n'utilise plus Google Places, ni les images des sites officiels, ni
 * d'autres banques d'images : une photo n'est affichée que si elle provient de
 * Wikimedia Commons, sous licence libre identifiée, avec son auteur et le lien
 * vers sa page de description. Sans photo libre, l'interface affiche une
 * illustration neutre de catégorie (voir CategoryIllustration), jamais une image
 * inventée.
 *
 * Ce module est pur (fetch injectable) pour être testé sans réseau.
 */

export const COMMONS_USER_AGENT =
  "GlobeLink/12.1 (+https://github.com/wassimvare/globelink; catalogue de voyage)";

// Hôtes d'images Wikimedia autorisés (liste blanche exacte) : les miniatures
// sont aussi servies depuis thumb.wikimedia.org.
export const COMMONS_IMAGE_HOSTS = new Set(["upload.wikimedia.org", "thumb.wikimedia.org"]);

export type CommonsAttribution = { label: string; url?: string | null };

export type CommonsImage = {
  url: string;
  fileTitle: string;
  descriptionUrl: string;
  author: string | null;
  license: string;
  licenseUrl: string | null;
  attributions: CommonsAttribution[];
};

export type CommonsPlaceQuery = {
  title: string;
  kind: "activity" | "restaurant" | "hotel" | "deal";
  latitude: number | null;
  longitude: number | null;
  city?: string | null;
  country?: string | null;
  wikidata?: string | null;
  wikipedia?: string | null;
  wikimediaCommons?: string | null;
  /** Ne consulter que les références directes (pas de recherche par nom). */
  fastOnly?: boolean;
  skipOpenKnowledge?: boolean;
};

type AnyRecord = Record<string, unknown>;
export type JsonFetcher = (url: string, timeoutMs?: number) => Promise<AnyRecord | null>;

const COMMONS_API = "https://commons.wikimedia.org/w/api.php";
const FREE_LICENSE =
  /^(cc0|cc[ -]by(-sa)?([ -]\d(\.\d)?)?|public domain|pd\b|pd-|attribution|gfdl|fal|ogl)/i;

const GENERIC_WORDS = new Set([
  "hotel",
  "restaurant",
  "cafe",
  "bar",
  "the",
  "le",
  "la",
  "les",
  "de",
  "des",
  "du",
  "and",
  "of",
]);

export function cleanText(value: unknown, max = 300) {
  return String(value ?? "")
    .replace(/<[^>]*>/g, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&quot;/g, '"')
    .replace(/&#0?39;/g, "'")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, max);
}

export function normalizeName(value: string) {
  return value
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

function significantTokens(value: string) {
  return normalizeName(value)
    .split(" ")
    .filter((token) => token.length >= 2 && !GENERIC_WORDS.has(token));
}

export function nameSimilarity(left: string, right: string) {
  const a = normalizeName(left);
  const b = normalizeName(right);
  if (!a || !b) return 0;
  if (a === b) return 1;
  if (a.includes(b) || b.includes(a)) return 0.93;
  const aa = significantTokens(left);
  const bb = new Set(significantTokens(right));
  if (!aa.length || !bb.size) return 0;
  return aa.filter((token) => bb.has(token)).length / Math.max(aa.length, bb.size);
}

export function haversineKm(lat1: number, lng1: number, lat2: number, lng2: number) {
  const toRad = (value: number) => (value * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
  return 6_371 * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

/** Extrait un nom de fichier Commons (« Tour Eiffel.jpg ») d'une URL ou d'un tag OSM. */
export function commonsFileName(value: unknown): string | null {
  const raw = cleanText(value, 1_000);
  if (!raw || /^Category:/i.test(raw)) return null;
  if (!/^https?:\/\//i.test(raw)) {
    // « File:Nom.jpg » serait lu comme une URL file: : on le traite comme un nom.
    const name = raw.replace(/^(File|Fichier|Image):/i, "").trim();
    if (!name || !/\.(jpe?g|png|webp|gif|tiff?|svg)$/i.test(name)) return null;
    return name.replace(/_/g, " ");
  }
  try {
    const url = new URL(raw);
    if (url.hostname === "upload.wikimedia.org") {
      const parts = decodeURIComponent(url.pathname).split("/").filter(Boolean);
      // /wikipedia/commons/a/ab/Nom.jpg ou /wikipedia/commons/thumb/a/ab/Nom.jpg/800px-Nom.jpg
      if (parts[1] !== "commons") return null;
      const thumb = parts[2] === "thumb";
      const name = thumb ? parts[5] : parts[4];
      return name ? name.replace(/_/g, " ") : null;
    }
    if (url.hostname.endsWith("commons.wikimedia.org")) {
      const decoded = decodeURIComponent(url.pathname);
      const match = decoded.match(/\/(?:wiki\/)?(?:File|Fichier|Special:FilePath)[:/](.+)$/i);
      return match?.[1] ? match[1].replace(/_/g, " ") : null;
    }
    return null;
  } catch {
    return null;
  }
}

export function isFreeCommonsLicense(license: string, metadata: AnyRecord = {}) {
  const nonFree = cleanText((metadata.NonFree as AnyRecord | undefined)?.value, 20);
  if (/^(true|1)$/i.test(nonFree)) return false;
  return FREE_LICENSE.test(license.trim());
}

/**
 * Convertit la réponse imageinfo/extmetadata de Commons en image affichable.
 * Retourne null si la licence n'est pas libre ou n'est pas identifiable.
 */
export function commonsImageFromPage(page: AnyRecord | undefined | null): CommonsImage | null {
  if (!page || page.missing !== undefined || page.invalid !== undefined) return null;
  const info = Array.isArray(page.imageinfo) ? (page.imageinfo[0] as AnyRecord | undefined) : null;
  if (!info) return null;
  const metadata = (
    info.extmetadata && typeof info.extmetadata === "object" ? info.extmetadata : {}
  ) as AnyRecord;
  const meta = (key: string, max = 300) =>
    cleanText((metadata[key] as AnyRecord | undefined)?.value, max);
  const license = meta("LicenseShortName", 80) || meta("UsageTerms", 120);
  if (!license || !isFreeCommonsLicense(license, metadata)) return null;
  const url = safeHttps(info.thumburl) ?? safeHttps(info.url);
  if (!url || !COMMONS_IMAGE_HOSTS.has(new URL(url).hostname)) return null;
  const fileTitle = cleanText(page.title, 320).replace(/^(File|Fichier):/i, "");
  const descriptionUrl =
    safeHttps(info.descriptionurl) ??
    `https://commons.wikimedia.org/wiki/File:${encodeURIComponent(fileTitle.replace(/ /g, "_"))}`;
  const author = meta("Artist", 160) || meta("Credit", 160) || null;
  const licenseUrl = safeHttps(meta("LicenseUrl", 400));
  return {
    url,
    fileTitle,
    descriptionUrl,
    author,
    license,
    licenseUrl,
    attributions: [
      {
        label: author ? `Wikimedia Commons · ${author}` : "Wikimedia Commons",
        url: descriptionUrl,
      },
      { label: license, url: licenseUrl },
    ],
  };
}

export function safeHttps(value: unknown): string | null {
  try {
    const url = new URL(cleanText(value, 2_000));
    return url.protocol === "https:" ? url.toString() : null;
  } catch {
    return null;
  }
}

export function createJsonFetcher(fetchImpl: typeof fetch = fetch): JsonFetcher {
  return async (url, timeoutMs = 6_000) => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const response = await fetchImpl(url, {
        signal: controller.signal,
        headers: { Accept: "application/json", "User-Agent": COMMONS_USER_AGENT },
      });
      if (!response.ok) return null;
      const value = (await response.json()) as unknown;
      return value && typeof value === "object" ? (value as AnyRecord) : null;
    } catch {
      return null;
    } finally {
      clearTimeout(timer);
    }
  };
}

function imageInfoUrl(params: Record<string, string>) {
  const url = new URL(COMMONS_API);
  url.searchParams.set("action", "query");
  url.searchParams.set("prop", "imageinfo");
  url.searchParams.set("iiprop", "url|extmetadata");
  url.searchParams.set(
    "iiextmetadatafilter",
    "Artist|Credit|LicenseShortName|LicenseUrl|UsageTerms|NonFree|ObjectName|ImageDescription|Categories",
  );
  url.searchParams.set("iiurlwidth", "1280");
  url.searchParams.set("format", "json");
  for (const [key, value] of Object.entries(params)) url.searchParams.set(key, value);
  return url.toString();
}

function pagesOf(json: AnyRecord | null): AnyRecord[] {
  const query = json?.query as AnyRecord | undefined;
  const pages = query?.pages;
  return pages && typeof pages === "object"
    ? (Object.values(pages as AnyRecord) as AnyRecord[])
    : [];
}

export async function commonsImageForFile(
  fileName: string,
  fetchJson: JsonFetcher,
): Promise<CommonsImage | null> {
  const name = commonsFileName(fileName) ?? cleanText(fileName, 400);
  if (!name) return null;
  const json = await fetchJson(imageInfoUrl({ titles: `File:${name}` }));
  return commonsImageFromPage(pagesOf(json)[0]);
}

async function wikidataP18(entityId: string, fetchJson: JsonFetcher) {
  if (!/^Q\d+$/i.test(entityId)) return null;
  const url = new URL("https://www.wikidata.org/w/api.php");
  url.searchParams.set("action", "wbgetclaims");
  url.searchParams.set("entity", entityId.toUpperCase());
  url.searchParams.set("property", "P18");
  url.searchParams.set("format", "json");
  const json = await fetchJson(url.toString());
  const claims = json?.claims as AnyRecord | undefined;
  const p18 = Array.isArray(claims?.P18) ? (claims.P18 as AnyRecord[]) : [];
  const value = ((p18[0]?.mainsnak as AnyRecord | undefined)?.datavalue as AnyRecord | undefined)
    ?.value;
  return cleanText(value, 600) || null;
}

/** Image principale d'un article Wikipédia, acceptée seulement si elle est hébergée sur Commons. */
async function wikipediaPageImage(reference: string, fetchJson: JsonFetcher) {
  const match = cleanText(reference, 400).match(/^([a-z-]{2,12}):(.+)$/i);
  if (!match) return null;
  const url = new URL(`https://${match[1].toLowerCase()}.wikipedia.org/w/api.php`);
  url.searchParams.set("action", "query");
  url.searchParams.set("prop", "pageimages");
  url.searchParams.set("piprop", "name");
  url.searchParams.set("titles", match[2].trim());
  url.searchParams.set("format", "json");
  const page = pagesOf(await fetchJson(url.toString()))[0];
  return cleanText(page?.pageimage, 600) || null;
}

async function wikidataSearchFile(query: CommonsPlaceQuery, fetchJson: JsonFetcher) {
  if (query.latitude == null || query.longitude == null) return null;
  const search = new URL("https://www.wikidata.org/w/api.php");
  search.searchParams.set("action", "wbsearchentities");
  search.searchParams.set("search", query.title);
  search.searchParams.set("language", "fr");
  search.searchParams.set("uselang", "fr");
  search.searchParams.set("type", "item");
  search.searchParams.set("limit", "6");
  search.searchParams.set("format", "json");
  const hits = (await fetchJson(search.toString(), 5_000))?.search;
  const ids = (Array.isArray(hits) ? (hits as AnyRecord[]) : [])
    .map((hit) => cleanText(hit.id, 40))
    .filter((id) => /^Q\d+$/i.test(id));
  if (!ids.length) return null;
  const entities = new URL("https://www.wikidata.org/w/api.php");
  entities.searchParams.set("action", "wbgetentities");
  entities.searchParams.set("ids", ids.join("|"));
  entities.searchParams.set("props", "claims|labels");
  entities.searchParams.set("languages", "fr|en");
  entities.searchParams.set("format", "json");
  const json = await fetchJson(entities.toString());
  const all = (
    json?.entities && typeof json.entities === "object" ? json.entities : {}
  ) as AnyRecord;
  let best: { file: string; score: number } | null = null;
  for (const id of ids) {
    const entity = all[id] as AnyRecord | undefined;
    const labels = (entity?.labels ?? {}) as AnyRecord;
    const name = cleanText(
      (labels.fr as AnyRecord | undefined)?.value || (labels.en as AnyRecord | undefined)?.value,
    );
    const similarity = nameSimilarity(query.title, name);
    if (similarity < 0.6) continue;
    const claims = (entity?.claims ?? {}) as AnyRecord;
    const coord = (
      (
        (Array.isArray(claims.P625) ? (claims.P625 as AnyRecord[]) : [])[0]?.mainsnak as
          AnyRecord | undefined
      )?.datavalue as AnyRecord | undefined
    )?.value as AnyRecord | undefined;
    const lat = Number(coord?.latitude);
    const lng = Number(coord?.longitude);
    if (!Number.isFinite(lat) || !Number.isFinite(lng)) continue;
    const distance = haversineKm(query.latitude, query.longitude, lat, lng);
    if (distance > 5) continue;
    const file = cleanText(
      (
        (
          (Array.isArray(claims.P18) ? (claims.P18 as AnyRecord[]) : [])[0]?.mainsnak as
            AnyRecord | undefined
        )?.datavalue as AnyRecord | undefined
      )?.value,
      600,
    );
    if (!file) continue;
    const score = similarity * 100 - distance * 8;
    if (!best || score > best.score) best = { file, score };
  }
  return best?.file ?? null;
}

async function commonsNameSearch(
  query: CommonsPlaceQuery,
  fetchJson: JsonFetcher,
): Promise<CommonsImage | null> {
  const text = `"${query.title.replace(/"/g, "")}" ${[query.city, query.country].filter(Boolean).join(" ")}`;
  const json = await fetchJson(
    imageInfoUrl({
      generator: "search",
      gsrsearch: text.slice(0, 220),
      gsrnamespace: "6",
      gsrlimit: "10",
    }),
  );
  const city = normalizeName(query.city ?? "");
  const placeTokens = significantTokens(query.title);
  let best: { image: CommonsImage; score: number } | null = null;
  for (const page of pagesOf(json)) {
    const image = commonsImageFromPage(page);
    if (!image) continue;
    const info = (Array.isArray(page.imageinfo) ? page.imageinfo[0] : {}) as AnyRecord;
    const metadata = (info.extmetadata ?? {}) as AnyRecord;
    const searchable = [
      image.fileTitle,
      cleanText((metadata.ObjectName as AnyRecord | undefined)?.value),
      cleanText((metadata.ImageDescription as AnyRecord | undefined)?.value, 600),
      cleanText((metadata.Categories as AnyRecord | undefined)?.value, 600),
    ].join(" ");
    const similarity = nameSimilarity(query.title, searchable);
    const tokens = new Set(significantTokens(searchable));
    const matched = placeTokens.filter((token) => tokens.has(token)).length;
    const citySeen = !city || normalizeName(searchable).includes(city);
    if (similarity < 0.72) continue;
    if (placeTokens.length >= 2 && matched < Math.min(2, placeTokens.length)) continue;
    if (!citySeen && similarity < 0.9) continue;
    const score = similarity * 100 + (citySeen ? 8 : 0) + matched * 4;
    if (!best || score > best.score) best = { image, score };
  }
  return best?.image ?? null;
}

/**
 * Ordre de résolution : référence Commons directe → Wikidata (P18) → image
 * d'article Wikipédia hébergée sur Commons → (si autorisé) recherche Wikidata
 * par nom et coordonnées → recherche dans Commons par nom.
 */
export async function resolveCommonsPlaceImage(
  query: CommonsPlaceQuery,
  fetchJson: JsonFetcher = createJsonFetcher(),
): Promise<CommonsImage | null> {
  const candidates: Array<() => Promise<string | null>> = [];
  if (query.wikimediaCommons) candidates.push(async () => query.wikimediaCommons ?? null);
  if (query.wikidata) candidates.push(() => wikidataP18(query.wikidata!, fetchJson));
  if (query.wikipedia) candidates.push(() => wikipediaPageImage(query.wikipedia!, fetchJson));
  for (const candidate of candidates) {
    const file = await candidate().catch(() => null);
    if (!file) continue;
    const image = await commonsImageForFile(file, fetchJson);
    if (image) return image;
  }
  if (query.fastOnly || query.skipOpenKnowledge || query.kind === "deal") return null;
  const searched = await wikidataSearchFile(query, fetchJson).catch(() => null);
  if (searched) {
    const image = await commonsImageForFile(searched, fetchJson);
    if (image) return image;
  }
  return commonsNameSearch(query, fetchJson).catch(() => null);
}
