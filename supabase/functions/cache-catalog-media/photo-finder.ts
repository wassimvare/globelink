// Recherche d'une photo libre pour une fiche du catalogue, sans IA ni
// service payant. Ordre de recherche :
//   1. référence directe (tag wikimedia_commons) ;
//   2. élément Wikidata : tag wikidata, sinon lien Wikipédia, sinon élément
//      proche (geosearch Wikidata) dont le nom correspond, à une distance
//      maximale qui dépend de la catégorie ;
//   3. image de l'élément (P18), puis meilleure image libre de sa catégorie
//      Commons (P373) ;
//   4. geosearch Commons à faible rayon, en ne gardant que les fichiers dont
//      le titre ou la description correspond au nom du lieu.
// Une photo n'est retenue que sous licence réutilisable commercialement avec
// attribution (CC0, CC BY, CC BY-SA, domaine public, Licence Ouverte), en
// JPEG/PNG/WebP d'au moins 640 px, et jamais s'il s'agit d'un logo, d'une
// carte, d'un plan, d'un blason ou d'un portrait.
//
// Module pur (fetch injecté) : testé sous Node avec des réponses simulées.

export type Json = Record<string, unknown>;

/** Lève TemporaryFetchError pour une panne réseau, un 429 ou un 5xx (nouvel essai sous 24 h). */
export type FetchJson = (url: URL) => Promise<Json>;

export class TemporaryFetchError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "TemporaryFetchError";
  }
}

/** true si l'erreur temporaire signale une limite de débit du serveur distant. */
export function isRateLimit(message: string): boolean {
  return /-(429|503)$/.test(message) || message === "upstream-maxlag";
}

export type PhotoCandidate = {
  id: string;
  provider: string;
  external_id: string;
  kind: string;
  title: string;
  category?: string | null;
  latitude: number | null;
  longitude: number | null;
  tags: Json | null;
};

export type PhotoMethod =
  "commons-tag" | "wikidata-p18" | "wikidata-category" | "commons-geosearch";

export type CommonsPhoto = {
  fileName: string;
  imageUrl: string;
  contentType: "image/jpeg" | "image/png" | "image/webp";
  width: number;
  height: number;
  sourcePageUrl: string;
  license: string;
  licenseUrl: string | null;
  attribution: string;
  method: PhotoMethod;
  wikidataId: string | null;
};

export type PhotoSearchResult =
  | { photo: CommonsPhoto; reason: null; wikidataId: string | null }
  | { photo: null; reason: PhotoRejection; wikidataId: string | null; candidateFile?: string };

export type PhotoRejection = "no-coordinates" | "no-match" | "license-or-media-rejected";

export const MIN_IMAGE_WIDTH = 640;
const COMMONS_API = "https://commons.wikimedia.org/w/api.php";
const WIKIDATA_API = "https://www.wikidata.org/w/api.php";
export const COMMONS_IMAGE_HOSTS = new Set(["upload.wikimedia.org", "thumb.wikimedia.org"]);
const EXTMETADATA_KEYS =
  "LicenseShortName|LicenseUrl|Artist|Credit|NonFree|ObjectName|ImageDescription|Categories|Assessments";

// ---------------------------------------------------------------- textes

export function clean(value: unknown, max = 1000) {
  return (
    String(value ?? "")
      .normalize("NFKC")
      // eslint-disable-next-line no-control-regex -- retire les caractères de contrôle
      .replace(/[\u0000-\u001F\u007F]/g, " ")
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, max)
  );
}

export function stripHtml(value: string) {
  return value
    .replace(/<[^>]+>/g, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&quot;/gi, '"')
    .replace(/&#0?39;|&apos;/gi, "'")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&nbsp;/gi, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function normalizeName(value: string) {
  return value
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

// Mots trop génériques pour identifier un lieu à eux seuls.
const GENERIC_WORDS = new Set(
  (
    "the le la les l de des du d et and of a au aux en sur sous saint sainte st ste " +
    "hotel restaurant cafe bar parc park jardin jardins garden gardens musee museum museo " +
    "eglise church chapelle chapel place square plaza piazza rue street fontaine fountain " +
    "chateau castle tour tower pont bridge monument memorial statue porte gate plage beach " +
    "lac lake mont mount centre center galerie gallery theatre theater cinema maison house " +
    "villa palais palace cathedrale cathedral basilique basilica abbaye abbey site ville city"
  ).split(" "),
);

export function significantTokens(value: string) {
  return normalizeName(value)
    .split(" ")
    .filter((token) => token.length >= 3 && !GENERIC_WORDS.has(token));
}

// Types de lieu (avec synonymes fr/en/es/it/pt/de) : « Église Saint-Pierre »
// ne doit pas correspondre à « Rue Saint-Pierre ».
const PLACE_TYPES: Record<string, string> = {};
for (const [type, words] of Object.entries({
  church: "eglise church iglesia chiesa igreja kirche",
  chapel: "chapelle chapel capilla cappella capela kapelle",
  cathedral: "cathedrale cathedral catedral cattedrale",
  basilica: "basilique basilica",
  abbey: "abbaye abbey abadia abbazia kloster",
  museum: "musee museum museo museu",
  gallery: "galerie gallery galeria galleria",
  park: "parc park parque parco",
  garden: "jardin jardins garden gardens jardim giardino garten",
  castle: "chateau castle castillo castello castelo schloss burg",
  palace: "palais palace palacio palazzo",
  tower: "tour tower torre turm",
  bridge: "pont bridge puente ponte brucke",
  square: "place square plaza piazza praca platz",
  street: "rue street calle rua strasse avenue boulevard",
  theater: "theatre theater teatro",
  beach: "plage beach playa spiaggia praia strand",
  lake: "lac lake lago",
  fountain: "fontaine fountain fuente fontana",
  gate: "porte gate puerta porta",
  house: "maison house casa haus",
  station: "gare station estacion stazione bahnhof",
  school: "ecole school escuela scuola schule lycee college",
  cemetery: "cimetiere cemetery cementerio cimitero friedhof",
  monument: "monument memorial statue",
})) {
  for (const word of words.split(" ")) PLACE_TYPES[word] = type;
}

export function placeTypes(value: string) {
  return new Set(
    normalizeName(value)
      .split(" ")
      .map((token) => PLACE_TYPES[token])
      .filter((type): type is string => Boolean(type)),
  );
}

/** Vrai si les deux noms annoncent des types de lieu différents (église / rue). */
function conflictingTypes(left: string, right: string) {
  const a = placeTypes(left);
  const b = placeTypes(right);
  if (!a.size || !b.size) return false;
  return ![...a].some((type) => b.has(type));
}

/** Similarité de noms (0 à 1) : égalité, inclusion, puis jetons significatifs communs. */
export function nameSimilarity(left: string, right: string) {
  const a = normalizeName(left);
  const b = normalizeName(right);
  if (!a || !b) return 0;
  if (a === b) return 1;
  const penalty = conflictingTypes(left, right) ? 0.5 : 1;
  const shorter = a.length <= b.length ? a : b;
  const longer = a.length <= b.length ? b : a;
  if (shorter.length >= 6 && ` ${longer} `.includes(` ${shorter} `)) return 0.9 * penalty;
  const aa = significantTokens(left);
  const bb = new Set(significantTokens(right));
  if (!aa.length || !bb.size) return 0;
  const shared = aa.filter((token) => bb.has(token)).length;
  return (shared / Math.max(aa.length, bb.size)) * penalty;
}

/**
 * Le fichier Commons parle-t-il de ce lieu ? Tous les jetons significatifs du
 * nom doivent figurer dans le titre, la description ou les catégories (un seul
 * peut manquer à partir de trois). Si le nom annonce un type de lieu (église,
 * musée…) et n'a qu'un jeton significatif, le type doit aussi y figurer ; un
 * type contraire (rue, gare…) sans le bon type écarte le fichier.
 */
export function fileMentionsPlace(placeName: string, searchable: string) {
  const tokens = significantTokens(placeName);
  if (!tokens.length) return false;
  const haystack = new Set(significantTokens(searchable));
  const matched = tokens.filter((token) => haystack.has(token)).length;
  if (!(matched === tokens.length || (tokens.length >= 3 && matched >= tokens.length - 1)))
    return false;
  const wanted = placeTypes(placeName);
  if (!wanted.size) return true;
  const present = placeTypes(searchable);
  const sameType = [...wanted].some((type) => present.has(type));
  if (sameType) return true;
  if (tokens.length === 1) return false;
  return present.size === 0;
}

export function haversineKm(lat1: number, lng1: number, lat2: number, lng2: number) {
  const toRad = (value: number) => (value * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
  return 6371 * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

// ---------------------------------------------------------------- licences

/**
 * Licences acceptées : CC0, CC BY, CC BY-SA (toutes versions et adaptations
 * nationales), domaine public, Licence Ouverte / Open Licence (Etalab).
 * Tout le reste est refusé (NC, ND, GFDL seule, licences inconnues…).
 */
export function isAllowedLicense(shortName: string, nonFree = "") {
  if (/^(true|1|yes)$/i.test(clean(nonFree, 20))) return false;
  const license = clean(stripHtml(shortName), 120)
    .toLowerCase()
    .replace(/[-_]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!license) return false;
  if (/^(public domain|domaine public|pd|pd \w+( \w+)?)$/.test(license)) return true;
  if (/^cc0( 1\.0)?( universal)?$/.test(license)) return true;
  if (/^cc by( sa)?( \d(\.\d)?)?( [a-z]{2,3})?$/.test(license)) return true;
  if (/^creative commons attribution( share alike)?( \d(\.\d)?)?$/.test(license)) return true;
  if (/^(licence ouverte|open licence|etalab)( v?\d(\.\d)?)?$/.test(license)) return true;
  if (/^etalab open license( \d(\.\d)?)?$/.test(license)) return true;
  return false;
}

/** Licence qui exige de citer l'auteur (tout sauf domaine public et CC0). */
function requiresAuthor(license: string) {
  return !/^(public domain|domaine public|pd\b|cc0)/i.test(license.trim());
}

// ---------------------------------------------------------------- filtres

const REJECTED_MEDIA =
  /\b(logos?|logotypes?|maps?|cartes?|karte|mapa|plans?|plano|floor ?plan|locator|location map|blasons?|coat of arms|armoiries|wappen|escudo|stemma|emblems?|embleme|flags?|drapeaux?|seals?|sceau|icons?|icone|pictogram\w*|diagrams?|diagramme|schemas?|signatures?|portraits?|selfie|headshot|mugshot|bust of|screenshot|capture d ecran)\b/;
const PERSON_CATEGORIES =
  /\b(portraits?|people|persons|personnes|men|women|hommes|femmes|male|female|actors?|actresses|politicians?|musicians?|singers?|athletes?)\b/;

export type MediaInfo = {
  title: string;
  mime: string;
  width: number;
  height: number;
  description: string;
  objectName: string;
  categories: string;
};

/** Motif de refus d'un média, ou null s'il est acceptable. */
export function mediaRejection(media: MediaInfo): string | null {
  if (!["image/jpeg", "image/png", "image/webp"].includes(media.mime)) return "format";
  if (!Number.isFinite(media.width) || media.width < MIN_IMAGE_WIDTH) return "too-small";
  const text = normalizeName(`${media.title} ${media.objectName}`);
  if (REJECTED_MEDIA.test(text)) return "not-a-photo";
  const categories = normalizeName(media.categories);
  if (REJECTED_MEDIA.test(categories)) return "not-a-photo";
  if (PERSON_CATEGORIES.test(categories)) return "person";
  return null;
}

// ---------------------------------------------------------------- Commons

function record(value: unknown): Json {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Json) : {};
}
function meta(metadata: Json, key: string, max = 1200) {
  return clean(record(metadata[key]).value, max);
}
function pagesOf(json: Json): Json[] {
  const pages = record(record(json.query).pages);
  return Object.values(pages).map(record);
}

/** Nom de fichier Commons à partir d'un tag (« File:X.jpg », URL Commons ou upload). */
export function commonsFilename(value: unknown): string | null {
  const raw = clean(value, 1000);
  if (!raw || /^Category:/i.test(raw)) return null;
  let name = raw;
  if (/^https?:\/\//i.test(raw)) {
    try {
      const url = new URL(raw);
      if (url.hostname === "commons.wikimedia.org") {
        const match = decodeURIComponent(url.pathname).match(
          /\/wiki\/(?:File|Fichier|Image):(.+)$/i,
        );
        if (!match) return null;
        name = match[1];
      } else if (COMMONS_IMAGE_HOSTS.has(url.hostname)) {
        const parts = decodeURIComponent(url.pathname).split("/").filter(Boolean);
        if (parts[1] !== "commons") return null;
        name = parts[2] === "thumb" ? (parts[5] ?? "") : (parts[4] ?? "");
      } else return null;
    } catch {
      return null;
    }
  }
  name = name
    .replace(/^(File|Fichier|Image):/i, "")
    .replace(/_/g, " ")
    .trim();
  if (!name || !/\.(jpe?g|png|webp|tiff?|gif|svg)$/i.test(name)) return null;
  return name;
}

function imageInfoParams(url: URL) {
  url.searchParams.set("action", "query");
  url.searchParams.set("format", "json");
  url.searchParams.set("formatversion", "1");
  url.searchParams.set("prop", "imageinfo");
  url.searchParams.set("iiprop", "url|size|mime|extmetadata");
  url.searchParams.set("iiurlwidth", "1600");
  url.searchParams.set("iiextmetadatafilter", EXTMETADATA_KEYS);
  url.searchParams.set("iiextmetadatalanguage", "fr");
  return url;
}

type Evaluated = {
  photo: Omit<CommonsPhoto, "method" | "wikidataId">;
  searchable: string;
  score: number;
};

/** Évalue une page imageinfo : licence, auteur, format, taille, nature du média. */
export function evaluateCommonsPage(page: Json): Evaluated | null {
  if ("missing" in page || "invalid" in page) return null;
  const info = Array.isArray(page.imageinfo) ? record(page.imageinfo[0]) : null;
  if (!info) return null;
  const metadata = record(info.extmetadata);
  const license = stripHtml(meta(metadata, "LicenseShortName", 120));
  if (!isAllowedLicense(license, meta(metadata, "NonFree", 20))) return null;
  const author = clean(
    stripHtml(meta(metadata, "Artist")) || stripHtml(meta(metadata, "Credit")),
    300,
  );
  if (!author && requiresAuthor(license)) return null;
  const title = clean(page.title, 400).replace(/^(File|Fichier):/i, "");
  const media: MediaInfo = {
    title,
    mime: clean(info.mime, 60).toLowerCase(),
    width: Number(info.width),
    height: Number(info.height),
    description: stripHtml(meta(metadata, "ImageDescription", 1500)),
    objectName: stripHtml(meta(metadata, "ObjectName", 300)),
    categories: meta(metadata, "Categories", 1500).replace(/\|/g, " "),
  };
  if (mediaRejection(media)) return null;
  const imageUrl = clean(info.thumburl ?? info.url, 2500);
  let parsed: URL;
  try {
    parsed = new URL(imageUrl);
  } catch {
    return null;
  }
  if (parsed.protocol !== "https:" || !COMMONS_IMAGE_HOSTS.has(parsed.hostname)) return null;
  const thumbMime = clean(info.thumbmime ?? info.mime, 60).toLowerCase();
  const contentType = (
    ["image/jpeg", "image/png", "image/webp"].includes(thumbMime) ? thumbMime : media.mime
  ) as CommonsPhoto["contentType"];
  const sourcePageUrl =
    clean(info.descriptionurl, 2500) ||
    `https://commons.wikimedia.org/wiki/File:${encodeURIComponent(title.replace(/ /g, "_"))}`;
  const licenseUrl = clean(meta(metadata, "LicenseUrl", 600), 600);
  const assessed = meta(metadata, "Assessments", 200) ? 3 : 0;
  const landscape = media.width >= media.height ? 1 : 0;
  const jpeg = media.mime === "image/jpeg" ? 1 : 0;
  return {
    photo: {
      fileName: title,
      imageUrl: parsed.toString(),
      contentType,
      width: media.width,
      height: media.height,
      sourcePageUrl,
      license,
      licenseUrl: /^https:\/\//.test(licenseUrl) ? licenseUrl : null,
      attribution: author || "Wikimedia Commons (domaine public)",
    },
    searchable: `${title} ${media.objectName} ${media.description} ${media.categories}`,
    score: assessed + landscape + jpeg + Math.min(media.width, 4000) / 2000,
  };
}

async function commonsFile(fetchJson: FetchJson, fileName: string) {
  const url = imageInfoParams(new URL(COMMONS_API));
  url.searchParams.set("titles", `File:${fileName}`);
  return evaluateCommonsPage(pagesOf(await fetchJson(url))[0] ?? {});
}

/** Meilleure image libre d'une catégorie Commons (P373). */
async function bestFromCategory(fetchJson: FetchJson, category: string, placeName: string) {
  const url = imageInfoParams(new URL(COMMONS_API));
  url.searchParams.set("generator", "categorymembers");
  url.searchParams.set("gcmtitle", `Category:${category.replace(/^Category:/i, "")}`);
  url.searchParams.set("gcmtype", "file");
  url.searchParams.set("gcmlimit", "30");
  let best: Evaluated | null = null;
  for (const page of pagesOf(await fetchJson(url))) {
    const evaluated = evaluateCommonsPage(page);
    if (!evaluated) continue;
    const score = evaluated.score + (fileMentionsPlace(placeName, evaluated.searchable) ? 2 : 0);
    if (!best || score > best.score) best = { ...evaluated, score };
  }
  return best;
}

/** Fichiers géolocalisés tout près, retenus seulement s'ils nomment le lieu. */
async function bestFromGeosearch(
  fetchJson: FetchJson,
  candidate: PhotoCandidate,
  radiusM: number,
  placeNames: string[],
) {
  const url = imageInfoParams(new URL(COMMONS_API));
  url.searchParams.set("generator", "geosearch");
  url.searchParams.set("ggscoord", `${candidate.latitude}|${candidate.longitude}`);
  url.searchParams.set("ggsradius", String(Math.round(radiusM)));
  url.searchParams.set("ggsnamespace", "6");
  url.searchParams.set("ggslimit", "30");
  let best: Evaluated | null = null;
  for (const page of pagesOf(await fetchJson(url))) {
    const evaluated = evaluateCommonsPage(page);
    if (!evaluated) continue;
    const nameable = `${evaluated.photo.fileName} ${evaluated.searchable}`;
    if (!placeNames.some((name) => fileMentionsPlace(name, nameable))) continue;
    if (!best || evaluated.score > best.score) best = evaluated;
  }
  return best;
}

// ---------------------------------------------------------------- Wikidata

type Entity = {
  id: string;
  labels: string[];
  p18: string | null;
  p373: string | null;
  humanOrList: boolean;
};

function claimValues(claims: Json, property: string): unknown[] {
  const rows = Array.isArray(claims[property]) ? (claims[property] as Json[]) : [];
  return rows
    .filter((row) => clean(row.rank, 20) !== "deprecated")
    .map((row) => record(record(row.mainsnak).datavalue).value)
    .filter((value) => value !== undefined && value !== null);
}

const EXCLUDED_TYPES = new Set(["Q5", "Q4167410", "Q13406463", "Q4167836", "Q11266439"]);

export function parseEntity(raw: Json): Entity | null {
  const id = clean(raw.id, 20);
  if (!/^Q\d+$/.test(id)) return null;
  const claims = record(raw.claims);
  const labels = [
    ...Object.values(record(raw.labels)).map((label) => clean(record(label).value, 200)),
    ...Object.values(record(raw.aliases)).flatMap((list) =>
      Array.isArray(list) ? list.map((alias) => clean(record(alias).value, 200)) : [],
    ),
  ].filter(Boolean);
  const types = claimValues(claims, "P31").map((value) => clean(record(value).id, 20));
  return {
    id,
    labels: Array.from(new Set(labels)),
    p18: commonsFilename(claimValues(claims, "P18")[0]),
    p373: clean(claimValues(claims, "P373")[0], 300) || null,
    humanOrList: types.some((type) => EXCLUDED_TYPES.has(type)),
  };
}

async function getEntities(fetchJson: FetchJson, ids: string[], props: string) {
  if (!ids.length) return [] as Json[];
  const url = new URL(WIKIDATA_API);
  url.searchParams.set("action", "wbgetentities");
  url.searchParams.set("ids", ids.join("|"));
  url.searchParams.set("props", props);
  url.searchParams.set("languages", "fr|en|es|it|de|pt|nl|ca");
  url.searchParams.set("format", "json");
  const entities = record((await fetchJson(url)).entities);
  return ids.map((id) => record(entities[id])).filter((entity) => !("missing" in entity));
}

async function entityFromWikipedia(fetchJson: FetchJson, reference: string) {
  const match = clean(reference, 300).match(/^([a-z]{2,12}):(.+)$/i);
  if (!match) return null;
  const url = new URL(WIKIDATA_API);
  url.searchParams.set("action", "wbgetentities");
  url.searchParams.set("sites", `${match[1].toLowerCase()}wiki`);
  url.searchParams.set("titles", match[2].trim());
  url.searchParams.set("props", "info");
  url.searchParams.set("format", "json");
  const entity = Object.values(record((await fetchJson(url)).entities)).map(record)[0];
  const id = clean(entity?.id, 20);
  return /^Q\d+$/.test(id) ? id : null;
}

/** Distance maximale entre la fiche et l'élément Wikidata, selon la catégorie. */
export function maxDistanceKm(candidate: PhotoCandidate) {
  const tags = record(candidate.tags);
  const value = (key: string) => clean(tags[key], 60).toLowerCase();
  const category = clean(candidate.category, 60).toLowerCase();
  const leisure = value("leisure");
  const natural = value("natural");
  const tourism = value("tourism");
  if (
    ["park", "garden", "nature_reserve"].includes(leisure) ||
    ["beach", "peak", "waterfall", "wood", "water", "bay", "cave_entrance"].includes(natural) ||
    ["zoo", "theme_park"].includes(tourism) ||
    /nature|parc|park|jardin|garden|plage|beach/.test(category)
  )
    return 2;
  if (["castle", "fort", "archaeological_site", "ruins"].includes(value("historic"))) return 0.6;
  if (candidate.kind === "restaurant" || candidate.kind === "hotel") return 0.15;
  return 0.3;
}

/** Rayon court de la geosearch Commons (photos prises sur place). */
export function geosearchRadiusM(candidate: PhotoCandidate) {
  return maxDistanceKm(candidate) >= 2 ? 500 : 150;
}

async function nearbyEntity(fetchJson: FetchJson, candidate: PhotoCandidate, names: string[]) {
  const radiusKm = maxDistanceKm(candidate);
  const url = new URL(WIKIDATA_API);
  url.searchParams.set("action", "query");
  url.searchParams.set("list", "geosearch");
  url.searchParams.set("gscoord", `${candidate.latitude}|${candidate.longitude}`);
  url.searchParams.set("gsradius", String(Math.round(radiusKm * 1000)));
  url.searchParams.set("gslimit", "25");
  url.searchParams.set("format", "json");
  const hits = (record(record(await fetchJson(url)).query).geosearch ?? []) as Json[];
  const nearby = (Array.isArray(hits) ? hits : [])
    .map((hit) => ({ id: clean(hit.title, 20), distKm: Number(hit.dist) / 1000 }))
    .filter((hit) => /^Q\d+$/.test(hit.id) && Number.isFinite(hit.distKm) && hit.distKm <= radiusKm)
    .slice(0, 25);
  if (!nearby.length) return null;
  const entities = (
    await getEntities(
      fetchJson,
      nearby.map((hit) => hit.id),
      "labels|aliases",
    )
  )
    .map(parseEntity)
    .filter((entity): entity is Entity => Boolean(entity));
  let best: { id: string; score: number } | null = null;
  for (const entity of entities) {
    const similarity = Math.max(
      0,
      ...entity.labels.flatMap((label) => names.map((name) => nameSimilarity(name, label))),
    );
    if (similarity < 0.8) continue;
    const distKm = nearby.find((hit) => hit.id === entity.id)?.distKm ?? radiusKm;
    const score = similarity * 100 - (distKm / radiusKm) * 20;
    if (!best || score > best.score) best = { id: entity.id, score };
  }
  return best?.id ?? null;
}

// ---------------------------------------------------------------- orchestration

function placeNames(candidate: PhotoCandidate) {
  const tags = record(candidate.tags);
  return Array.from(
    new Set(
      [candidate.title, tags["name:fr"], tags["name:en"], tags.alt_name, tags.official_name]
        .map((value) => clean(value, 200))
        .filter((value) => value.length >= 3),
    ),
  );
}

function withMethod(
  evaluated: Evaluated,
  method: PhotoMethod,
  wikidataId: string | null,
): CommonsPhoto {
  return { ...evaluated.photo, method, wikidataId };
}

export async function findCatalogPhoto(
  candidate: PhotoCandidate,
  fetchJson: FetchJson,
): Promise<PhotoSearchResult> {
  const tags = record(candidate.tags);
  const names = placeNames(candidate);
  let rejectedFile: string | undefined;

  // 1. Référence Commons directe sur la fiche (OSM, Wikivoyage).
  const direct = commonsFilename(tags.wikimedia_commons ?? tags.commons ?? tags.image);
  if (direct) {
    const evaluated = await commonsFile(fetchJson, direct);
    if (evaluated)
      return { photo: withMethod(evaluated, "commons-tag", null), reason: null, wikidataId: null };
    rejectedFile = direct;
  }

  const located =
    typeof candidate.latitude === "number" &&
    typeof candidate.longitude === "number" &&
    Number.isFinite(candidate.latitude) &&
    Number.isFinite(candidate.longitude) &&
    !(candidate.latitude === 0 && candidate.longitude === 0);

  // 2. Élément Wikidata : tag, lien Wikipédia, puis recherche à proximité.
  let wikidataId = /^Q\d+$/i.test(clean(tags.wikidata, 40))
    ? clean(tags.wikidata, 40).toUpperCase()
    : null;
  if (!wikidataId && clean(tags.wikipedia, 300))
    wikidataId = await entityFromWikipedia(fetchJson, clean(tags.wikipedia, 300));
  if (!wikidataId && located && names.some((name) => significantTokens(name).length > 0))
    wikidataId = await nearbyEntity(fetchJson, candidate, names);

  if (wikidataId) {
    const entity = (await getEntities(fetchJson, [wikidataId], "labels|aliases|claims")).map(
      parseEntity,
    )[0];
    if (entity && !entity.humanOrList) {
      // 3a. Image principale de l'élément.
      if (entity.p18) {
        const evaluated = await commonsFile(fetchJson, entity.p18);
        if (evaluated)
          return {
            photo: withMethod(evaluated, "wikidata-p18", entity.id),
            reason: null,
            wikidataId: entity.id,
          };
        rejectedFile ??= entity.p18;
      }
      // 3b. Meilleure image libre de la catégorie Commons de l'élément.
      if (entity.p373) {
        const best = await bestFromCategory(fetchJson, entity.p373, names[0] ?? candidate.title);
        if (best)
          return {
            photo: withMethod(best, "wikidata-category", entity.id),
            reason: null,
            wikidataId: entity.id,
          };
      }
    }
  }

  // 4. Geosearch Commons à faible rayon (activités seulement), avec nom vérifié.
  if (!located)
    return {
      photo: null,
      reason: rejectedFile ? "license-or-media-rejected" : "no-coordinates",
      wikidataId,
      candidateFile: rejectedFile,
    };
  if (candidate.kind === "activity" && names.some((name) => significantTokens(name).length > 0)) {
    const best = await bestFromGeosearch(fetchJson, candidate, geosearchRadiusM(candidate), names);
    if (best)
      return { photo: withMethod(best, "commons-geosearch", wikidataId), reason: null, wikidataId };
  }
  return {
    photo: null,
    reason: rejectedFile ? "license-or-media-rejected" : "no-match",
    wikidataId,
    candidateFile: rejectedFile,
  };
}

/** Fetch JSON poli : User-Agent identifiable, délai, erreurs temporaires distinguées. */
export function createFetchJson(
  userAgent: string,
  fetchImpl: typeof fetch = fetch,
  timeoutMs = 10_000,
): FetchJson {
  const allowed = new Set(["commons.wikimedia.org", "www.wikidata.org"]);
  return async (url: URL) => {
    if (url.protocol !== "https:" || !allowed.has(url.hostname))
      throw new Error("blocked-upstream-host");
    url.searchParams.set("maxlag", "5");
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    let response: Response;
    try {
      response = await fetchImpl(url, {
        signal: controller.signal,
        headers: { Accept: "application/json", "User-Agent": userAgent },
      });
    } catch (error) {
      throw new TemporaryFetchError(
        `network-${clean(error instanceof Error ? error.name : error, 40)}`,
      );
    } finally {
      clearTimeout(timer);
    }
    if (response.status === 429 || response.status >= 500)
      throw new TemporaryFetchError(`upstream-${response.status}`);
    if (!response.ok) throw new Error(`upstream-${response.status}`);
    const json = record(await response.json());
    // maxlag : l'API répond 200 avec une erreur « maxlag » quand les serveurs sont chargés.
    if (clean(record(json.error).code, 40) === "maxlag")
      throw new TemporaryFetchError("upstream-maxlag");
    return json;
  };
}

// ---------------------------------------------------------------- DATAtourisme

export type OpenDataPhoto = {
  imageUrl: string;
  sourcePageUrl: string;
  license: string;
  licenseUrl: string | null;
  attribution: string;
};

/**
 * Photo DATAtourisme retenue par le connecteur (droits ouverts déclarés dans
 * la fiche). Revérifiée ici : licence acceptée, crédit, lien vers la fiche
 * DATAtourisme. Il faut un lien de source : sans lui, pas de photo.
 */
export function datatourismePhoto(tags: Json | null): OpenDataPhoto | null {
  const record = tags ?? {};
  const text = (key: string, max = 600) => clean(record[key], max);
  const imageUrl = text("datatourisme_image_url", 1500);
  const license = text("datatourisme_image_license", 80);
  const attribution = text("datatourisme_image_credit", 300);
  const source = text("datatourisme_uri", 600);
  if (!imageUrl || !license || !source) return null;
  if (!isAllowedLicense(license)) return null;
  if (!attribution && requiresAuthor(license)) return null;
  let image: URL;
  let page: URL;
  try {
    image = new URL(imageUrl);
    page = new URL(source);
  } catch {
    return null;
  }
  if (image.protocol !== "https:" || image.username || image.password) return null;
  if (page.protocol !== "https:" || !/(^|\.)datatourisme\.fr$/.test(page.hostname)) return null;
  const licenseUrl = text("datatourisme_image_license_url", 600);
  return {
    imageUrl: image.toString(),
    sourcePageUrl: page.toString(),
    license,
    licenseUrl: /^https:\/\//.test(licenseUrl) ? licenseUrl : null,
    attribution: attribution || "Domaine public",
  };
}
