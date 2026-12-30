// Partie pure du moteur « Recherche GlobeLink » : conversion des lignes SQL,
// filtres complémentaires (ouvert maintenant, enfants, haut de gamme) et appel
// de la fonction PostgreSQL `search_catalog`.

import type { LiveCatalogItem, LiveCatalogKind } from "@/lib/live-catalog";
import { isOpenAt, timeZoneForPlace } from "./opening-hours";
import type { ParsedTravelQuery } from "./query-parser";
import {
  catalogItemAttribution,
  safeHttpsUrl,
  type CatalogAttribution,
} from "./source-attribution";

export type SearchCatalogRow = {
  id: string;
  provider: string;
  external_id: string;
  kind: LiveCatalogKind;
  slug: string;
  title: string;
  description: string | null;
  category: string | null;
  city: string | null;
  country: string | null;
  latitude: number | null;
  longitude: number | null;
  image_url: string | null;
  source_url: string;
  booking_url: string | null;
  price_text: string | null;
  opening_hours: string | null;
  tags: Record<string, unknown> | null;
  fetched_at: string;
  distance_km: number | null;
  budget_level: number | null;
  quality: number | null;
  text_rank: number | null;
  score: number | null;
};

export type SearchTagValue = string | number | boolean;
/** Fiche publique et sérialisable (compatible avec les composants du catalogue). */
export type SearchCatalogItem = Omit<LiveCatalogItem, "tags"> & {
  tags: Record<string, SearchTagValue>;
};

export type CatalogSearchHit = {
  item: SearchCatalogItem;
  distanceKm: number | null;
  budgetLevel: 1 | 2 | 3 | null;
  openNow: boolean | null;
  score: number;
  attribution: CatalogAttribution;
};

/** Fiche renvoyée au navigateur, avec ses points forts déjà rédigés. */
export type GlobeLinkSearchResult = CatalogSearchHit & { highlights: string[] };

export type CatalogSearchOutcome = {
  hits: CatalogSearchHit[];
  /** Vrai si les mots-clés ont été ignorés faute de résultat exact. */
  relaxedKeywords: boolean;
  /** Fiches écartées car leur horaire est inconnu alors que « ouvert maintenant » était demandé. */
  unknownHoursSkipped: number;
};

export type SearchRpcClient = {
  rpc: (
    fn: "search_catalog" | "get_area_guide" | "get_city_sheet" | "reserve_free_ai_usage",
    args: Record<string, unknown>,
  ) => PromiseLike<{ data: unknown; error: { message: string } | null }>;
};

// Seules les clés utiles à l'affichage et aux licences quittent le serveur.
const PUBLIC_TAG_KEYS = [
  "amenity",
  "tourism",
  "leisure",
  "historic",
  "natural",
  "cuisine",
  "wheelchair",
  "fee",
  "website",
  "wikidata",
  "wikipedia",
  "wikimedia_commons",
  "image",
  "osm_license",
  "wikivoyage_lang",
  "wikivoyage_section",
  "wikivoyage_authors",
  "wikivoyage_history_url",
  "wikivoyage_section_label",
  "wikivoyage_url",
  "verification_status",
  "inception_year",
  "wikidata_website",
  "feed_title",
  "feed_author",
  "feed_license",
  "feed_license_url",
  "needs_review",
  "catalog_image_status",
  "catalog_image_storage_path",
  "catalog_image_source",
  "catalog_image_source_url",
  "catalog_image_license",
  "catalog_image_license_url",
  "catalog_image_attribution",
  "datatourisme_uri",
  "datatourisme_publisher",
  "datatourisme_event_start",
  "datatourisme_event_end",
] as const;

const ADULT_ONLY = /\b(bar|pub|nightclub|boite de nuit|casino|stripclub|biergarten)\b/;

function publicTags(tags: Record<string, unknown> | null) {
  const output: Record<string, SearchTagValue> = {};
  if (!tags) return output;
  for (const key of PUBLIC_TAG_KEYS) {
    const value = tags[key];
    if (typeof value === "string" || typeof value === "boolean" || typeof value === "number")
      output[key] = value;
  }
  return output;
}

function finiteOrNull(value: unknown) {
  const number = typeof value === "number" ? value : Number(value);
  return value === null || value === undefined || !Number.isFinite(number) ? null : number;
}

export function rowToHit(row: SearchCatalogRow, now: Date): CatalogSearchHit {
  const tags = publicTags(row.tags);
  const latitude = finiteOrNull(row.latitude);
  const longitude = finiteOrNull(row.longitude);
  const item: SearchCatalogItem = {
    id: row.id,
    provider: row.provider,
    external_id: row.external_id,
    kind: row.kind,
    slug: row.slug,
    title: row.title,
    description: row.description,
    category: row.category,
    city: row.city,
    country: row.country,
    country_code: null,
    latitude,
    longitude,
    image_url: safeHttpsUrl(row.image_url),
    source_url: row.source_url,
    booking_url: safeHttpsUrl(row.booking_url),
    price_amount: null,
    currency: null,
    price_text: row.price_text,
    rating: null,
    reviews_count: 0,
    opening_hours: row.opening_hours,
    tags,
    fetched_at: row.fetched_at,
    valid_until: null,
  };
  const budget = finiteOrNull(row.budget_level);
  return {
    item,
    distanceKm: finiteOrNull(row.distance_km),
    budgetLevel: budget === 1 || budget === 2 || budget === 3 ? budget : null,
    openNow: isOpenAt(row.opening_hours, now, timeZoneForPlace(row.country, longitude)),
    score: finiteOrNull(row.score) ?? 0,
    attribution: catalogItemAttribution({
      provider: row.provider,
      source_url: row.source_url,
      tags: row.tags,
    }),
  };
}

function isAdultOnly(hit: CatalogSearchHit) {
  const tags = hit.item.tags ?? {};
  const text = `${hit.item.category ?? ""} ${String(tags.amenity ?? "")}`.toLowerCase();
  return ADULT_ONLY.test(text);
}

/** Filtres appliqués après SQL, là où l'information n'est connue qu'en TypeScript. */
export function refineHits(hits: CatalogSearchHit[], parsed: ParsedTravelQuery, limit: number) {
  let unknownHoursSkipped = 0;
  let output = hits;
  if (parsed.children) output = output.filter((hit) => !isAdultOnly(hit));
  if (parsed.openNow) {
    output = output.filter((hit) => {
      if (hit.openNow === null) unknownHoursSkipped += 1;
      return hit.openNow === true;
    });
  }
  if (parsed.budget === "high") {
    // Préférence, pas filtre : les fiches haut de gamme connues passent devant.
    output = [...output].sort((a, b) => Number(b.budgetLevel === 3) - Number(a.budgetLevel === 3));
  }
  return { hits: output.slice(0, limit), unknownHoursSkipped };
}

export function searchRpcArgs(parsed: ParsedTravelQuery, keywords: string | null, limit: number) {
  const hasPoint = parsed.latitude !== null && parsed.longitude !== null;
  return {
    p_query: keywords || null,
    p_city: parsed.city,
    // Le pays n'est transmis que sans ville : les fiches l'écrivent parfois dans leur langue.
    p_country: parsed.city ? null : parsed.country,
    p_kinds: parsed.kinds.length ? parsed.kinds : null,
    p_themes: parsed.themes.length ? parsed.themes : null,
    p_latitude: hasPoint ? parsed.latitude : null,
    p_longitude: hasPoint ? parsed.longitude : null,
    p_radius_km: hasPoint ? 12 : null,
    p_budget_max: parsed.budgetMax,
    p_wheelchair: parsed.wheelchair,
    p_limit: limit,
    p_offset: 0,
  };
}

export async function runCatalogSearch(
  client: SearchRpcClient,
  parsed: ParsedTravelQuery,
  options: { limit?: number; now?: Date } = {},
): Promise<CatalogSearchOutcome> {
  const limit = Math.min(Math.max(options.limit ?? 8, 1), 30);
  const now = options.now ?? new Date();
  // Réserve plus large quand un filtre TypeScript va écarter des fiches.
  const sqlLimit =
    parsed.openNow || parsed.children || parsed.budget === "high"
      ? Math.min(limit * 4, 100)
      : limit;

  const call = async (keywords: string | null) => {
    const { data, error } = await client.rpc(
      "search_catalog",
      searchRpcArgs(parsed, keywords, sqlLimit),
    );
    if (error) throw new Error(`SEARCH_UNAVAILABLE: ${error.message}`);
    return (Array.isArray(data) ? (data as SearchCatalogRow[]) : []).map((row) =>
      rowToHit(row, now),
    );
  };

  let relaxedKeywords = false;
  let rows = await call(parsed.keywords || null);
  // Sans résultat exact mais avec une catégorie, on retente sans les mots-clés.
  // Une ville seule ne suffit pas : on renverrait des fiches sans rapport.
  if (!rows.length && parsed.keywords && (parsed.kinds.length || parsed.themes.length)) {
    rows = await call(null);
    relaxedKeywords = rows.length > 0;
  }
  const refined = refineHits(rows, parsed, limit);
  return { hits: refined.hits, relaxedKeywords, unknownHoursSkipped: refined.unknownHoursSkipped };
}
