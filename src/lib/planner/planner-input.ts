// Préférences du planificateur tirées de la demande en langage courant, par
// règles (aucune IA) : rythme, centres d'intérêt, budget, contraintes.

import { normalizeQueryText, parseTravelQuery } from "@/lib/search/query-parser";
import type { SearchCatalogItem } from "@/lib/search/catalog-search";
import type { CatalogAttribution } from "@/lib/search/source-attribution";
import { cachedCatalogImage } from "@/lib/catalog-storage";
import type { PlannerPace, PlannerPhoto, PlannerPlace, PlannerTheme } from "./trip-planner";

export type PlannerPreferences = {
  pace: PlannerPace;
  interests: PlannerTheme[];
  keywords: string[];
  wheelchair: boolean;
  children: boolean;
  budgetPreference: "low" | "medium" | "high" | null;
};

const CALM =
  /\b(calmes?|tranquilles?|detente|detendue?s?|relax|relaxante?s?|doucement|cool|lente?s?|slow|repos|sans se presser)\b/;
const INTENSE =
  /\b(intenses?|charges?|chargees?|soutenue?s?|denses?|maximum|max|un maximum|rythme rapide|tout voir|marathon)\b/;

// Mots des formulaires existants (« Musées », « Randonnée »…) vers les thèmes.
const INTEREST_THEMES: Array<{ pattern: RegExp; theme: PlannerTheme }> = [
  {
    pattern: /\b(musees?|temples?|design|photo|art|histoire|patrimoine|monuments?)\b/,
    theme: "culture",
  },
  { pattern: /\b(plages?|randonnees?|iles?|nature|parcs?|jardins?|surf|yoga)\b/, theme: "nature" },
  { pattern: /\b(loisirs?|vie nocturne|zoo|aquarium|parc d attractions)\b/, theme: "loisirs" },
];

export function parsePlannerPreferences(
  query: string,
  extraInterests: string[] = [],
): PlannerPreferences {
  const parsed = parseTravelQuery(query);
  const text = normalizeQueryText(`${query} ${extraInterests.join(" ")}`);
  const pace: PlannerPace = CALM.test(text) ? "calme" : INTENSE.test(text) ? "intense" : "normal";
  const interests = new Set<PlannerTheme>(parsed.themes);
  for (const rule of INTEREST_THEMES) if (rule.pattern.test(text)) interests.add(rule.theme);
  const keywords = parsed.keywords
    .split(" ")
    .filter((word) => word.length >= 3 && !CALM.test(word) && !INTENSE.test(word))
    .slice(0, 6);
  return {
    pace,
    interests: Array.from(interests),
    keywords,
    wheelchair: parsed.wheelchair,
    children: parsed.children || /\b(famille|enfants?|kids?|bebes?)\b/.test(text),
    budgetPreference: parsed.budget,
  };
}

const ADULT_ONLY = /\b(bar|pub|nightclub|casino|stripclub|biergarten)\b/;

export function themesForItem(
  item: Pick<SearchCatalogItem, "kind" | "category" | "tags">,
): PlannerTheme[] {
  const tags = item.tags ?? {};
  const text = normalizeQueryText(
    `${item.category ?? ""} ${String(tags.tourism ?? "")} ${String(tags.leisure ?? "")} ${String(tags.historic ?? "")} ${String(tags.natural ?? "")} ${String(tags.amenity ?? "")}`,
  );
  const themes = new Set<PlannerTheme>();
  if (
    /\b(museum|musee|gallery|galerie|artwork|monument|memorial|castle|chateau|ruins|archaeological|church|cathedral|place of worship|theatre|historic|attraction)\b/.test(
      text,
    ) ||
    tags.historic
  )
    themes.add("culture");
  if (
    /\b(park|parc|garden|jardin|nature reserve|beach|plage|viewpoint|peak|waterfall|forest|bois)\b/.test(
      text,
    ) ||
    tags.natural
  )
    themes.add("nature");
  if (
    /\b(zoo|aquarium|theme park|water park|swimming pool|piscine|playground|sports centre|cinema)\b/.test(
      text,
    )
  )
    themes.add("loisirs");
  return Array.from(themes);
}

export function isFreeItem(item: Pick<SearchCatalogItem, "tags">) {
  const tags = item.tags ?? {};
  if (tags.fee === "yes") return false;
  if (tags.fee === "no") return true;
  return (
    ["park", "garden", "nature_reserve"].includes(String(tags.leisure ?? "")) ||
    ["viewpoint"].includes(String(tags.tourism ?? "")) ||
    Boolean(tags.natural)
  );
}

export function toPlannerPlace(hit: {
  item: SearchCatalogItem;
  budgetLevel: 1 | 2 | 3 | null;
  score: number;
  attribution: {
    sourceLabel: string;
    sourceUrl: string | null;
    license: string;
    image?: CatalogAttribution["image"];
  };
}): PlannerPlace | null {
  const { item } = hit;
  if (item.kind === "deal") return null;
  const tags = item.tags ?? {};
  return {
    id: item.id,
    title: item.title,
    kind: item.kind,
    category: item.category,
    latitude: item.latitude,
    longitude: item.longitude,
    openingHours: item.opening_hours,
    budgetLevel: hit.budgetLevel,
    score: Math.max(0, Math.min(1, hit.score)),
    themes: themesForItem(item),
    wheelchair: typeof tags.wheelchair === "string" ? tags.wheelchair : null,
    free: isFreeItem(item),
    adultOnly: ADULT_ONLY.test(
      normalizeQueryText(`${item.category ?? ""} ${String(tags.amenity ?? "")}`),
    ),
    sourceLabel: hit.attribution.sourceLabel,
    sourceUrl: hit.attribution.sourceUrl,
    license: hit.attribution.license,
    photo: plannerPhoto(item, hit.attribution.image ?? null),
  };
}

/** Photo stockée et créditée uniquement ; sinon rien (illustration de catégorie). */
function plannerPhoto(
  item: SearchCatalogItem,
  image: CatalogAttribution["image"] | null,
): PlannerPhoto | null {
  const url = cachedCatalogImage(item);
  if (!url || !image) return null;
  return {
    url,
    source: image.source,
    author: image.author,
    license: image.license,
    licenseUrl: image.licenseUrl,
    sourceUrl: image.sourceUrl,
  };
}
