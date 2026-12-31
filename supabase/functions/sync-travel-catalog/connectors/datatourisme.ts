// Connecteur DATAtourisme (France), désactivé par défaut.
//
// Source : API officielle DATAtourisme v1 (https://api.datatourisme.fr/v1),
// clé gratuite délivrée par DATAtourisme et rangée dans le coffre (Vault)
// sous le nom « globelink_datatourisme_api_key ». La clé passe dans l'en-tête
// X-API-Key, jamais dans l'URL ni dans les journaux.
//
// Données : Licence Ouverte / Open Licence 2.0 (Etalab), attribution
// « DATAtourisme » + producteur de la fiche. Import prioritaire des
// activités, visites, sites culturels et naturels (placeOfInterest hors
// hébergements et restauration), circuits (tour) et événements à venir
// (entertainmentAndEvent, avec leurs dates). Les événements passés sont
// ignorés ; un événement expire le lendemain de sa dernière date.
//
// Photos : retenues seulement si la fiche indique des droits ouverts
// (Licence Ouverte, CC0, CC BY, CC BY-SA, domaine public), un crédit, et
// une période de droits en cours. Sinon : pas de photo.
//
// Module pur (fetch injecté) : testé sous Node avec un extrait simulé.

import {
  addDaysIso,
  type Area,
  type CatalogRow,
  cleanText,
  type ExistingItem,
  type Fetcher,
  findDuplicate,
  haversineKm,
  normalizeName,
  numberOrNull,
  politeFetch,
  safeHttps,
  slugify,
  validCoordinates,
  websiteUrl,
} from "./shared.ts";

export const DATATOURISME_PROVIDER = "datatourisme";
export const DATATOURISME_API = "https://api.datatourisme.fr/v1";
export const DATATOURISME_LICENSE = "Licence Ouverte 2.0";
export const DATATOURISME_LICENSE_URL = "https://www.etalab.gouv.fr/licence-ouverte-open-licence/";
/** Quota de l'API : 1 000 requêtes/heure. On reste très en dessous. */
export const MAX_PAGES_PER_ENDPOINT = 2;
export const PAGE_SIZE = 100;
const POI_VALIDITY_DAYS = 45;
const MIN_PHOTO_WIDTH = 640;

const FIELDS = [
  "uuid",
  "uri",
  "label",
  "type",
  "isLocatedAt.geo",
  "isLocatedAt.address",
  "isLocatedAt.textOpeningHoursSpecification",
  "hasDescription",
  "hasMainRepresentation",
  "hasContact.homepage",
  "hasBeenCreatedBy.legalName",
  "hasBeenPublishedBy.legalName",
  "takesPlaceAt",
  "lastUpdate",
].join(",");

type Json = Record<string, unknown>;

export type DatatourismeEndpoint = "placeOfInterest" | "tour" | "entertainmentAndEvent";

export type DatatourismePhoto = {
  url: string;
  credit: string;
  license: string;
  licenseUrl: string | null;
  mime: string | null;
  width: number | null;
};

export type DatatourismePoi = {
  uuid: string;
  uri: string | null;
  title: string;
  types: string[];
  description: string | null;
  latitude: number | null;
  longitude: number | null;
  city: string | null;
  address: string | null;
  website: string | null;
  openingHours: string | null;
  publisher: string | null;
  eventStart: string | null;
  eventEnd: string | null;
  photo: DatatourismePhoto | null;
  photoRejected: string | null;
  lastUpdate: string | null;
};

// ---------------------------------------------------------------- lecture

function record(value: unknown): Json {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Json) : {};
}

function list(value: unknown): unknown[] {
  if (value === null || value === undefined) return [];
  return Array.isArray(value) ? value : [value];
}

/**
 * Texte multilingue : chaîne simple, tableau, ou objet par langue
 * ({ fr: "…" }, { "@fr": "…" }, { fr: ["…"] }). Français d'abord.
 */
export function pickText(value: unknown, max = 2000): string | null {
  if (typeof value === "string") return cleanText(value, max) || null;
  if (Array.isArray(value)) {
    for (const entry of value) {
      const text = pickText(entry, max);
      if (text) return text;
    }
    return null;
  }
  const object = record(value);
  for (const key of ["fr", "@fr", "fr-FR", "en", "@en", "value", "@value"]) {
    if (key in object) {
      const text = pickText(object[key], max);
      if (text) return text;
    }
  }
  for (const entry of Object.values(object)) {
    const text = pickText(entry, max);
    if (text) return text;
  }
  return null;
}

function typesOf(raw: Json): string[] {
  return list(raw.type)
    .map((value) => cleanText(typeof value === "string" ? value : record(value).key, 80))
    .map((value) => value.replace(/^.*[#/:]/, ""))
    .filter(Boolean);
}

function dateOnly(value: unknown): string | null {
  const text = cleanText(value, 40);
  const match = text.match(/^(\d{4}-\d{2}-\d{2})/);
  return match ? match[1] : null;
}

// ---------------------------------------------------------------- droits des photos

/**
 * Droits ouverts déclarés dans la fiche (champ isCoveredBy, texte libre).
 * Seules les mentions explicites d'une licence réutilisable commercialement
 * avec attribution sont acceptées. « Libre de droits », « © … » ou
 * « droits réservés » ne suffisent pas : pas de photo.
 */
export function openRights(value: unknown): { license: string; licenseUrl: string | null } | null {
  const text = cleanText(pickText(value, 200) ?? "", 200)
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase();
  if (!text) return null;
  if (
    /\b(nc|nd|non[- ]?commercial|no[- ]?derivs?|pas d'utilisation commerciale|reserves?|reserved|interdit)\b/.test(
      text,
    )
  )
    return null;
  if (/licence ouverte|open licen[cs]e|etalab/.test(text))
    return { license: "Licence Ouverte 2.0", licenseUrl: DATATOURISME_LICENSE_URL };
  if (/\bcc0\b|creative commons zero|publicdomain\/zero/.test(text))
    return { license: "CC0 1.0", licenseUrl: "https://creativecommons.org/publicdomain/zero/1.0/" };
  if (/domaine public|public domain/.test(text))
    return { license: "Domaine public", licenseUrl: null };
  const version = text.match(/\b([1-4]\.0)\b/)?.[1] ?? "4.0";
  if (/\bcc[ -]?by[ -]?sa\b|attribution[ -]+share[ -]?alike|paternite.*partage/.test(text))
    return {
      license: `CC BY-SA ${version}`,
      licenseUrl: `https://creativecommons.org/licenses/by-sa/${version}/`,
    };
  if (/\bcc[ -]?by\b|creative commons attribution\b|paternite/.test(text))
    return {
      license: `CC BY ${version}`,
      licenseUrl: `https://creativecommons.org/licenses/by/${version}/`,
    };
  return null;
}

/** Photo principale si ses droits sont ouverts ; sinon le motif du refus. */
export function photoFromPoi(
  raw: Json,
  now: Date,
): { photo: DatatourismePhoto | null; rejected: string | null } {
  const media = record(list(raw.hasMainRepresentation)[0]);
  if (!Object.keys(media).length) return { photo: null, rejected: null };
  const annotation = record(list(media.hasAnnotation)[0]);
  const resource = record(list(media.hasRelatedResource)[0]);
  const url = safeHttps(pickText(resource.locator, 1500));
  if (!url) return { photo: null, rejected: "url" };
  const mime =
    cleanText(
      pickText(record(list(resource.hasMimeType)[0]).label ?? resource.hasMimeType, 60),
      60,
    ).toLowerCase() || null;
  if (mime && !["image/jpeg", "image/png", "image/webp"].includes(mime))
    return { photo: null, rejected: "format" };
  const width = numberOrNull(resource.width);
  if (width !== null && width < MIN_PHOTO_WIDTH) return { photo: null, rejected: "too-small" };
  const rights = openRights(annotation.isCoveredBy);
  if (!rights) return { photo: null, rejected: "rights" };
  const today = now.toISOString().slice(0, 10);
  const start = dateOnly(annotation.rightsStartDate);
  const end = dateOnly(annotation.rightsEndDate);
  if ((start && start > today) || (end && end < today))
    return { photo: null, rejected: "rights-period" };
  const credit = cleanText(pickText(annotation.credits, 300) ?? "", 300);
  if (!credit && rights.license !== "Domaine public" && !rights.license.startsWith("CC0"))
    return { photo: null, rejected: "credit" };
  return {
    photo: {
      url,
      credit: credit || "Domaine public",
      license: rights.license,
      licenseUrl: rights.licenseUrl,
      mime,
      width,
    },
    rejected: null,
  };
}

// ---------------------------------------------------------------- normalisation

/** Événement terminé (dernière date passée) : ignoré. */
export function eventDates(raw: Json): { start: string | null; end: string | null } {
  const periods = list(raw.takesPlaceAt).map(record);
  const starts = periods
    .map((period) => dateOnly(period.startDate))
    .filter((d): d is string => !!d)
    .sort();
  const ends = periods
    .map((period) => dateOnly(period.endDate) ?? dateOnly(period.startDate))
    .filter((d): d is string => !!d)
    .sort();
  return { start: starts[0] ?? null, end: ends[ends.length - 1] ?? null };
}

export function parsePoi(raw: Json, now: Date): DatatourismePoi | null {
  const uuid = cleanText(raw.uuid, 80);
  const title = cleanText(pickText(raw.label, 200) ?? "", 200);
  if (!/^[0-9a-f-]{8,64}$/i.test(uuid) || title.length < 2) return null;
  const place = record(list(raw.isLocatedAt)[0]);
  const geo = record(place.geo);
  const latitude = numberOrNull(geo.latitude);
  const longitude = numberOrNull(geo.longitude);
  const address = record(list(place.address)[0]);
  const descriptions = list(raw.hasDescription).map(record);
  const description =
    descriptions.map((entry) => pickText(entry.shortDescription, 600)).find(Boolean) ??
    descriptions.map((entry) => pickText(entry.description, 600)).find(Boolean) ??
    null;
  const contact = record(list(raw.hasContact)[0]);
  const publisher =
    pickText(record(list(raw.hasBeenPublishedBy)[0]).legalName, 160) ??
    pickText(record(raw.hasBeenCreatedBy).legalName, 160) ??
    pickText(record(list(raw.hasBeenCreatedBy)[0]).legalName, 160);
  const dates = eventDates(raw);
  const { photo, rejected } = photoFromPoi(raw, now);
  return {
    uuid,
    uri: safeHttps(raw.uri),
    title,
    types: typesOf(raw),
    description: description ? cleanText(description, 600) : null,
    latitude: validCoordinates(latitude, longitude) ? latitude : null,
    longitude: validCoordinates(latitude, longitude) ? longitude : null,
    city:
      pickText(address.addressLocality, 120) ?? pickText(record(address.hasAddressCity).label, 120),
    address: pickText(address.streetAddress, 200),
    website: websiteUrl(pickText(contact.homepage, 500)),
    openingHours: pickText(place.textOpeningHoursSpecification, 300),
    publisher,
    eventStart: dates.start,
    eventEnd: dates.end,
    photo,
    photoRejected: rejected,
    lastUpdate: cleanText(raw.lastUpdate, 40) || null,
  };
}

const EXCLUDED_TYPES =
  /^(Accommodation|Hotel|HotelTrade|Camping|CampingAndCaravanning|RentalAccommodation|CollectiveAccommodation|FoodEstablishment|Restaurant|BarOrPub|FastFoodRestaurant|TastingProvider|Store|ServiceProvider|LocalTouristOffice|TouristInformationCenter|Transport|Product)$/i;

/**
 * Classement vers le schéma du catalogue, avec les catégories déjà connues
 * de l'Explorer (musee, attraction, park, event, activite). Les tags
 * tourism/historic/leisure ne servent qu'au classement par thème du moteur de
 * recherche (culture, nature, loisirs) ; la source reste provider = datatourisme.
 */
export function classify(types: string[], endpoint: DatatourismeEndpoint) {
  const has = (pattern: RegExp) => types.some((type) => pattern.test(type));
  if (endpoint === "entertainmentAndEvent" || has(/^(EntertainmentAndEvent|Event|.*Event)$/))
    return { category: "event", tags: { event: "yes" } };
  if (endpoint === "tour" || has(/^Tour$|Itinerary|Walking|Cycling/))
    return { category: "activite", tags: { route: "hiking" } };
  if (has(/Museum|Interpretation|Exhibition/))
    return { category: "musee", tags: { tourism: "museum" } };
  if (
    has(
      /Cultural|Religious|Church|Cathedral|Castle|Remarkable|Monument|Archaeolog|Heritage(?!.*Natural)/,
    )
  )
    return { category: "attraction", tags: { historic: "yes" } };
  if (has(/Natural|Park|Garden|Beach|Lake|River|Forest|Cave|Viewpoint|Mountain/))
    return { category: "park", tags: { leisure: "park" } };
  if (has(/Sport|Leisure|ThemePark|Zoo|Aquarium|Amusement|Activity/))
    return { category: "attraction", tags: { leisure: "sports_centre" } };
  return { category: "attraction", tags: { tourism: "attraction" } };
}

export function isImportable(poi: DatatourismePoi, endpoint: DatatourismeEndpoint, now: Date) {
  if (!poi.latitude || !poi.longitude) return false;
  if (endpoint !== "entertainmentAndEvent" && poi.types.some((type) => EXCLUDED_TYPES.test(type)))
    return false;
  if (endpoint === "entertainmentAndEvent") {
    const today = now.toISOString().slice(0, 10);
    if (!poi.eventEnd || poi.eventEnd < today) return false;
  }
  return true;
}

function photoTags(photo: DatatourismePhoto | null): Json {
  if (!photo) return {};
  return {
    datatourisme_image_url: photo.url,
    datatourisme_image_credit: photo.credit,
    datatourisme_image_license: photo.license,
    datatourisme_image_license_url: photo.licenseUrl,
  };
}

export function toCatalogRow(
  poi: DatatourismePoi,
  endpoint: DatatourismeEndpoint,
  area: Area,
  now: Date,
): CatalogRow {
  const { category, tags } = classify(poi.types, endpoint);
  const sourceUrl = poi.uri ?? `${DATATOURISME_API}/catalog/${poi.uuid}`;
  const validUntil = poi.eventEnd
    ? new Date(`${poi.eventEnd}T23:59:59Z`).toISOString()
    : addDaysIso(POI_VALIDITY_DAYS, now);
  return {
    provider: DATATOURISME_PROVIDER,
    external_id: poi.uuid,
    kind: "activity",
    slug: slugify(`${poi.title}-${poi.city ?? area.city}-${poi.uuid.slice(0, 8)}`),
    title: poi.title,
    description: poi.description,
    category,
    city: poi.city ?? area.city,
    country: area.country,
    country_code: area.country_code,
    latitude: poi.latitude,
    longitude: poi.longitude,
    // Jamais d'image distante : la photo libre est copiée par cache-catalog-media.
    image_url: null,
    source_url: sourceUrl,
    booking_url: null,
    price_amount: null,
    currency: null,
    price_text: null,
    rating: null,
    reviews_count: 0,
    opening_hours: poi.openingHours,
    tags: {
      ...tags,
      datatourisme_uuid: poi.uuid,
      datatourisme_uri: poi.uri,
      datatourisme_types: poi.types.slice(0, 12).join(","),
      datatourisme_publisher: poi.publisher,
      datatourisme_license: DATATOURISME_LICENSE,
      datatourisme_event_start: poi.eventStart,
      datatourisme_event_end: poi.eventEnd,
      datatourisme_photo_rejected: poi.photoRejected,
      ...(poi.website ? { website: poi.website } : {}),
      ...(poi.address ? { address: poi.address } : {}),
      ...photoTags(poi.photo),
    },
    area_id: area.id,
    fetched_at: now.toISOString(),
    valid_until: validUntil,
    published: true,
    admin_hidden: false,
  };
}

// ---------------------------------------------------------------- fusion avec OSM

export type MergeUpdate = {
  target: ExistingItem;
  tags: Json;
  description: string | null;
  openingHours: string | null;
};

/**
 * Doublon d'un lieu OpenStreetMap (nom proche + coordonnées proches) : pas de
 * nouvelle fiche, le lieu OSM est enrichi (lien DATAtourisme, description et
 * horaires s'ils manquent, photo libre s'il n'en a pas).
 */
type OsmItem = ExistingItem & { description?: string | null; opening_hours?: string | null };

/**
 * Index des lieux OpenStreetMap d'une zone, construit une fois par zone.
 * Sans lui, chaque fiche DATAtourisme était comparée par le nom aux ~4 000
 * lieux de la zone : des millions de calculs, et la fonction était coupée sur
 * le Raspberry (« CPU time hard limit reached », 31/12/2026). Avec lui, seuls
 * les lieux des cases voisines (≈ 200 m) sont comparés.
 */
export type OsmIndex = {
  all: OsmItem[];
  cells: Map<string, OsmItem[]>;
  byWikidata: Map<string, OsmItem>;
};

const CELL_DEG = 0.002; // ≈ 220 m en latitude
const MATCH_RADIUS_KM = 0.15; // rayon de findDuplicate (0,15 km), ≥ 0,08 km de containedName

function cellKey(lat: number, lng: number) {
  return `${Math.floor(lat / CELL_DEG)}:${Math.floor(lng / CELL_DEG)}`;
}

export function indexOsm(osm: OsmItem[]): OsmIndex {
  const cells = new Map<string, OsmItem[]>();
  const byWikidata = new Map<string, OsmItem>();
  for (const item of osm) {
    const wikidata = String(item.tags?.wikidata ?? "");
    if (wikidata && !byWikidata.has(wikidata)) byWikidata.set(wikidata, item);
    if (!validCoordinates(item.latitude, item.longitude)) continue;
    const key = cellKey(item.latitude as number, item.longitude as number);
    const bucket = cells.get(key);
    if (bucket) bucket.push(item);
    else cells.set(key, [item]);
  }
  return { all: osm, cells, byWikidata };
}

function nearbyOsm(index: OsmIndex, lat: number, lng: number): OsmItem[] {
  const latSteps = Math.ceil(MATCH_RADIUS_KM / (111.32 * CELL_DEG));
  const cosLat = Math.max(Math.cos((lat * Math.PI) / 180), 0.05);
  const lngSteps = Math.ceil(MATCH_RADIUS_KM / (111.32 * cosLat * CELL_DEG));
  const row = Math.floor(lat / CELL_DEG);
  const col = Math.floor(lng / CELL_DEG);
  const found: OsmItem[] = [];
  for (let dy = -latSteps; dy <= latSteps; dy += 1)
    for (let dx = -lngSteps; dx <= lngSteps; dx += 1) {
      const bucket = index.cells.get(`${row + dy}:${col + dx}`);
      if (bucket) found.push(...bucket);
    }
  return found;
}

export function mergeWithOsm(row: CatalogRow, osm: OsmItem[] | OsmIndex): MergeUpdate | null {
  if (row.tags.event === "yes") return null; // un événement n'est pas un lieu
  const index = Array.isArray(osm) ? indexOsm(osm) : osm;
  const wikidata = String(row.tags?.wikidata ?? "");
  let target: ExistingItem | null = wikidata ? (index.byWikidata.get(wikidata) ?? null) : null;
  if (!target) {
    if (validCoordinates(row.latitude, row.longitude)) {
      const nearby = nearbyOsm(index, row.latitude as number, row.longitude as number);
      target = findDuplicate(row, nearby) ?? containedName(row, nearby);
    } else {
      // Fiche sans coordonnées (rare) : seule une similarité de nom très forte
      // permet la fusion, comme avant.
      target = findDuplicate(row, index.all);
    }
  }
  if (!target) return null;
  const current = (target.tags ?? {}) as Json;
  const hasPhoto = Boolean(current.catalog_image_storage_path);
  const merged: Json = {
    ...current,
    datatourisme_uuid: row.tags.datatourisme_uuid,
    datatourisme_uri: row.tags.datatourisme_uri,
    datatourisme_publisher: row.tags.datatourisme_publisher,
    datatourisme_license: DATATOURISME_LICENSE,
    datatourisme_merged_at: row.fetched_at,
  };
  if (!current.website && row.tags.website) merged.datatourisme_website = row.tags.website;
  if (!hasPhoto && row.tags.datatourisme_image_url) {
    for (const key of [
      "datatourisme_image_url",
      "datatourisme_image_credit",
      "datatourisme_image_license",
      "datatourisme_image_license_url",
    ])
      merged[key] = row.tags[key];
  }
  const located = target as ExistingItem & {
    description?: string | null;
    opening_hours?: string | null;
  };
  return {
    target,
    tags: merged,
    description: located.description ? null : row.description,
    openingHours: located.opening_hours ? null : row.opening_hours,
  };
}

/**
 * Noms emboîtés à moins de 80 m (« Musée des Beaux-Arts » / « Musée des
 * Beaux-Arts de Lyon ») : même lieu, même si la similarité globale est faible.
 */
function containedName(row: CatalogRow, osm: ExistingItem[]): ExistingItem | null {
  if (!validCoordinates(row.latitude, row.longitude)) return null;
  const name = normalizeName(row.title);
  let best: { item: ExistingItem; distance: number } | null = null;
  for (const item of osm) {
    if (item.kind !== row.kind || !validCoordinates(item.latitude, item.longitude)) continue;
    const other = normalizeName(item.title);
    const shorter = name.length <= other.length ? name : other;
    const longer = name.length <= other.length ? other : name;
    if (shorter.length < 8 || !` ${longer} `.includes(` ${shorter} `)) continue;
    const distance = haversineKm(
      { lat: row.latitude as number, lng: row.longitude as number },
      { lat: item.latitude as number, lng: item.longitude as number },
    );
    if (distance <= 0.08 && (!best || distance < best.distance)) best = { item, distance };
  }
  return best?.item ?? null;
}

// ---------------------------------------------------------------- requêtes

export function catalogUrl(endpoint: DatatourismeEndpoint, area: Area, now: Date) {
  const url = new URL(`${DATATOURISME_API}/${endpoint}`);
  const radiusKm = Math.max(1, Math.min(30, Math.round(area.radius_m / 1000)));
  url.searchParams.set(
    "geo_distance",
    `${area.latitude.toFixed(5)},${area.longitude.toFixed(5)},${radiusKm}km`,
  );
  url.searchParams.set("page_size", String(PAGE_SIZE));
  url.searchParams.set("lang", "fr,en");
  url.searchParams.set("fields", FIELDS);
  if (endpoint === "placeOfInterest")
    url.searchParams.set("filters", "type[nin]=Accommodation,FoodEstablishment");
  if (endpoint === "entertainmentAndEvent")
    url.searchParams.set("filters", `takesPlaceAt.endDate[gte]=${now.toISOString().slice(0, 10)}`);
  return url.toString();
}

/** Suit les liens « next » de l'API (au plus MAX_PAGES_PER_ENDPOINT pages). */
export async function fetchDatatourisme(
  fetcher: Fetcher,
  endpoint: DatatourismeEndpoint,
  area: Area,
  options: {
    apiKey: string;
    userAgent: string;
    now: Date;
    maxPages?: number;
    pause?: () => Promise<unknown>;
    /** Horodatage (ms) au-delà duquel on ne demande plus de page suivante. */
    deadline?: number;
  },
): Promise<Json[]> {
  const objects: Json[] = [];
  let next: string | null = catalogUrl(endpoint, area, options.now);
  for (let page = 0; next && page < (options.maxPages ?? MAX_PAGES_PER_ENDPOINT); page += 1) {
    const url = new URL(next, DATATOURISME_API);
    // Le lien « next » peut contenir la clé : on la retire, elle part dans l'en-tête.
    url.searchParams.delete("api_key");
    if (url.protocol !== "https:" || url.hostname !== "api.datatourisme.fr") break;
    const response = await politeFetch(fetcher, url.toString(), {
      userAgent: options.userAgent,
      accept: "application/json",
      init: { headers: { "X-API-Key": options.apiKey } },
      // Court : le passage DATAtourisme n'a qu'environ 35 s au total.
      timeoutMs: 12_000,
    });
    const body = record(await response.json());
    objects.push(...list(body.objects).map(record));
    const meta = record(body.meta);
    next = typeof meta.next === "string" && meta.next ? meta.next : null;
    if (next && options.deadline && Date.now() > options.deadline) break;
    if (next && options.pause) await options.pause();
  }
  return objects;
}

export const DATATOURISME_ENDPOINTS: DatatourismeEndpoint[] = [
  "placeOfInterest",
  "tour",
  "entertainmentAndEvent",
];
