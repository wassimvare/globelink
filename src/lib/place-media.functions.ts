import { createServerFn } from "@tanstack/react-start";
import { shouldTryOpenKnowledgeFallback } from "./catalog-media-fallback";
import { cleanText, resolveCommonsPlaceImage, safeHttps } from "./commons-media";

export type PlaceMediaAttribution = {
  label: string;
  url?: string | null;
};

/**
 * Photo d'un lieu. Depuis le passage « zéro coût », la seule source est
 * Wikimedia Commons (licence libre vérifiée, auteur et lien de la page).
 */
export type ResolvedPlaceMedia = {
  url: string | null;
  source: "wikimedia" | null;
  matchedName?: string | null;
  license?: string | null;
  author?: string | null;
  attributions: PlaceMediaAttribution[];
};

export type PlaceMediaInput = {
  title: string;
  kind: "activity" | "restaurant" | "hotel" | "deal";
  latitude: number | null;
  longitude: number | null;
  city?: string | null;
  country?: string | null;
  wikidata?: string | null;
  wikipedia?: string | null;
  wikimediaCommons?: string | null;
  address?: string | null;
  website?: string | null;
  skipOfficialSite?: boolean;
  skipOpenKnowledge?: boolean;
  fastOnly?: boolean;
};

const EMPTY: ResolvedPlaceMedia = { url: null, source: null, matchedName: null, attributions: [] };
const CACHE_TTL = 12 * 60 * 60_000;
const cache = new Map<string, { expires: number; value: ResolvedPlaceMedia }>();

export function verifiedPlaceMediaQueryKey(
  placeId: string,
  input: PlaceMediaInput,
  variant = "primary",
) {
  return [
    "catalog-image",
    "verified-place-media-v9-commons-only",
    variant,
    placeId,
    input.title,
    input.kind,
    input.latitude ?? null,
    input.longitude ?? null,
    input.city ?? null,
    input.country ?? null,
    input.wikidata ?? null,
    input.wikipedia ?? null,
    input.wikimediaCommons ?? null,
    input.skipOpenKnowledge === true,
    input.fastOnly === true,
  ] as const;
}

function validateInput(data: PlaceMediaInput): PlaceMediaInput {
  const title = cleanText(data?.title, 180);
  if (title.length < 2) throw new Error("Nom de lieu invalide");
  const latitude = data?.latitude == null ? null : Number(data.latitude);
  const longitude = data?.longitude == null ? null : Number(data.longitude);
  if (latitude != null && (!Number.isFinite(latitude) || latitude < -90 || latitude > 90))
    throw new Error("Latitude invalide");
  if (longitude != null && (!Number.isFinite(longitude) || longitude < -180 || longitude > 180))
    throw new Error("Longitude invalide");
  if ((latitude == null) !== (longitude == null)) throw new Error("Coordonnées incomplètes");
  const kind = ["activity", "restaurant", "hotel", "deal"].includes(data?.kind)
    ? data.kind
    : "activity";
  const wikidata = cleanText(data?.wikidata, 40);
  const wikipedia = cleanText(data?.wikipedia, 300);
  return {
    title,
    kind,
    latitude,
    longitude,
    city: cleanText(data?.city, 100) || null,
    country: cleanText(data?.country, 100) || null,
    wikidata: /^Q\d+$/i.test(wikidata) ? wikidata.toUpperCase() : null,
    wikipedia: /^[a-z-]{2,12}:.+/i.test(wikipedia) ? wikipedia : null,
    wikimediaCommons: cleanText(data?.wikimediaCommons, 600) || null,
    address: cleanText(data?.address, 320) || null,
    website: safeHttps(data?.website),
    skipOfficialSite: true,
    skipOpenKnowledge: data?.skipOpenKnowledge === true,
    fastOnly: data?.fastOnly === true,
  };
}

export async function resolvePlaceMediaFromCommons(
  data: PlaceMediaInput,
): Promise<ResolvedPlaceMedia> {
  const key = verifiedPlaceMediaQueryKey("", data).join("|");
  const cached = cache.get(key);
  if (cached && cached.expires > Date.now()) return cached.value;
  const image = await resolveCommonsPlaceImage({
    ...data,
    skipOpenKnowledge: !shouldTryOpenKnowledgeFallback(data),
  }).catch(() => null);
  const value: ResolvedPlaceMedia = image
    ? {
        url: image.url,
        source: "wikimedia",
        matchedName: image.fileTitle,
        license: image.license,
        author: image.author,
        attributions: image.attributions,
      }
    : EMPTY;
  cache.set(key, { expires: Date.now() + CACHE_TTL, value });
  if (cache.size > 2_000) cache.delete(cache.keys().next().value as string);
  return value;
}

export const resolveVerifiedPlaceMedia = createServerFn({ method: "POST" })
  .validator((data: PlaceMediaInput) => validateInput(data))
  .handler(async ({ data }) => resolvePlaceMediaFromCommons(data));
