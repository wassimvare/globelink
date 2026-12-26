import { createServerFn } from "@tanstack/react-start";
import { cleanText } from "./commons-media";
import { resolvePlaceMediaFromCommons } from "./place-media.functions";

export type PublicPlaceMediaInput = {
  title: string;
  kind: "activity" | "restaurant" | "hotel" | "deal";
  latitude: number | null;
  longitude: number | null;
  city?: string | null;
  country?: string | null;
};

/**
 * Recherche de photo publique par nom et coordonnées. Elle délègue désormais au
 * résolveur Wikimedia Commons : plus d'image de site officiel ni d'imagerie de
 * rue (KartaView), dont la licence n'est pas vérifiable pour chaque fiche.
 */
export type PublicPlaceMediaResult = {
  url: string | null;
  source: "wikimedia" | null;
  matchedName: string | null;
  attributions: Array<{ label: string; url?: string | null }>;
};

function validateInput(raw: PublicPlaceMediaInput): PublicPlaceMediaInput {
  const kind = ["activity", "restaurant", "hotel", "deal"].includes(String(raw?.kind))
    ? raw.kind
    : "activity";
  const latitude = raw?.latitude == null ? null : Number(raw.latitude);
  const longitude = raw?.longitude == null ? null : Number(raw.longitude);
  const validPair =
    Number.isFinite(latitude) &&
    Number.isFinite(longitude) &&
    Math.abs(latitude!) <= 90 &&
    Math.abs(longitude!) <= 180;
  return {
    title: cleanText(raw?.title, 220),
    kind,
    latitude: validPair ? latitude : null,
    longitude: validPair ? longitude : null,
    city: cleanText(raw?.city, 120) || null,
    country: cleanText(raw?.country, 120) || null,
  };
}

export function publicPlaceMediaQueryKey(input: PublicPlaceMediaInput) {
  return [
    "public-place-media-v3-commons",
    input.title,
    input.kind,
    input.latitude ?? null,
    input.longitude ?? null,
    input.city ?? null,
    input.country ?? null,
  ] as const;
}

export const resolvePublicPlaceMedia = createServerFn({ method: "POST" })
  .validator((data: PublicPlaceMediaInput) => validateInput(data))
  .handler(async ({ data }): Promise<PublicPlaceMediaResult> => {
    if (data.title.length < 2)
      return { url: null, source: null, matchedName: null, attributions: [] };
    const media = await resolvePlaceMediaFromCommons({ ...data, fastOnly: false });
    return {
      url: media.url,
      source: media.source,
      matchedName: media.matchedName ?? null,
      attributions: media.attributions,
    };
  });
