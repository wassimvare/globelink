// Connecteur Wikidata (SPARQL) : fiche de la ville d'une zone (population,
// monnaie, langues, fuseau horaire, site officiel, pages Wikivoyage) et
// enrichissement des monuments du catalogue qui portent un identifiant
// Wikidata (site officiel, protection patrimoniale, date de création,
// image Commons). Données CC0 1.0.

import {
  type Area,
  cleanText,
  type Fetcher,
  haversineKm,
  politeFetch,
  safeHttps,
} from "./shared.ts";

export const WIKIDATA_LICENSE = "CC0 1.0";
export const WIKIDATA_LICENSE_URL = "https://creativecommons.org/publicdomain/zero/1.0/";
const SPARQL_ENDPOINT = "https://query.wikidata.org/sparql";
export const MAX_ENRICH_BATCH = 50;

type Binding = Record<string, { type: string; value: string; "xml:lang"?: string } | undefined>;

export type CityFacts = {
  wikidataId: string;
  label: string;
  population: number | null;
  currency: string | null;
  currencyCode: string | null;
  languages: string[];
  timezones: string[];
  officialWebsite: string | null;
  wikivoyage: { fr: string | null; en: string | null };
  sourceUrl: string;
};

export type MonumentFacts = {
  wikidataId: string;
  officialWebsite: string | null;
  heritage: string[];
  inceptionYear: number | null;
  commonsImage: string | null;
  latitude: number | null;
  longitude: number | null;
};

function entityId(uri: string | undefined) {
  return uri?.match(/Q\d+$/)?.[0] ?? null;
}

function value(binding: Binding, key: string) {
  return binding[key]?.value ?? "";
}

async function sparql(fetcher: Fetcher, query: string, userAgent: string) {
  const response = await politeFetch(fetcher, SPARQL_ENDPOINT, {
    userAgent,
    accept: "application/sparql-results+json",
    timeoutMs: 55_000,
    init: {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded;charset=UTF-8" },
      body: new URLSearchParams({ query }).toString(),
    },
  });
  const json = (await response.json()) as { results?: { bindings?: Binding[] } };
  return json.results?.bindings ?? [];
}

/** Ville la plus peuplée dans un rayon de 15 km autour du centre de la zone. */
export function cityFactsQuery(area: Pick<Area, "latitude" | "longitude">, strictCity = true) {
  const point = `Point(${area.longitude.toFixed(4)} ${area.latitude.toFixed(4)})`;
  const typeFilter = strictCity
    ? "?city wdt:P31/wdt:P279* wd:Q515 ."
    : "?city wdt:P31 ?type . VALUES ?type { wd:Q486972 wd:Q3957 wd:Q532 wd:Q1549591 wd:Q5119 wd:Q15284 } .";
  return `SELECT ?city ?cityLabel ?population ?website ?tz ?tzLabel ?countryTzLabel ?currencyLabel ?currencyCode ?langLabel ?frwv ?enwv WHERE {
  SERVICE wikibase:around {
    ?city wdt:P625 ?loc .
    bd:serviceParam wikibase:center "${point}"^^geo:wktLiteral .
    bd:serviceParam wikibase:radius "15" .
  }
  ${typeFilter}
  OPTIONAL { ?city wdt:P1082 ?population }
  OPTIONAL { ?city wdt:P856 ?website }
  OPTIONAL { ?city wdt:P421 ?tz }
  OPTIONAL {
    ?city wdt:P17 ?country .
    OPTIONAL { ?country wdt:P38 ?currency . OPTIONAL { ?currency wdt:P498 ?currencyCode } }
    OPTIONAL { ?country wdt:P37 ?lang }
    OPTIONAL { ?country wdt:P421 ?countryTz }
  }
  OPTIONAL { ?frwv schema:about ?city ; schema:isPartOf <https://fr.wikivoyage.org/> . }
  OPTIONAL { ?enwv schema:about ?city ; schema:isPartOf <https://en.wikivoyage.org/> . }
  SERVICE wikibase:label { bd:serviceParam wikibase:language "fr,en". }
}
LIMIT 400`;
}

function wikivoyageTitle(uri: string) {
  const match = uri.match(/^https:\/\/(fr|en)\.wikivoyage\.org\/wiki\/(.+)$/);
  return match ? decodeURIComponent(match[2]).replace(/_/g, " ") : null;
}

/** Regroupe les lignes SPARQL (une par combinaison) en une fiche de ville. */
export function parseCityFacts(bindings: Binding[]): CityFacts | null {
  const byCity = new Map<string, Binding[]>();
  for (const binding of bindings) {
    const id = entityId(binding.city?.value);
    if (!id) continue;
    byCity.set(id, [...(byCity.get(id) ?? []), binding]);
  }
  let best: CityFacts | null = null;
  for (const [id, rows] of byCity) {
    const populations = rows
      .map((row) => Number(value(row, "population")))
      .filter((number) => Number.isFinite(number) && number > 0);
    const uniq = (key: string) =>
      Array.from(new Set(rows.map((row) => cleanText(value(row, key), 120)).filter(Boolean)));
    const ownTz = uniq("tzLabel");
    const facts: CityFacts = {
      wikidataId: id,
      label: cleanText(value(rows[0], "cityLabel"), 120) || id,
      population: populations.length ? Math.max(...populations) : null,
      currency: uniq("currencyLabel")[0] ?? null,
      currencyCode: uniq("currencyCode")[0] ?? null,
      languages: uniq("langLabel").slice(0, 4),
      timezones: (ownTz.length ? ownTz : uniq("countryTzLabel")).slice(0, 3),
      officialWebsite: rows.map((row) => safeHttps(value(row, "website"))).find(Boolean) ?? null,
      wikivoyage: {
        fr: rows.map((row) => wikivoyageTitle(value(row, "frwv"))).find(Boolean) ?? null,
        en: rows.map((row) => wikivoyageTitle(value(row, "enwv"))).find(Boolean) ?? null,
      },
      sourceUrl: `https://www.wikidata.org/wiki/${id}`,
    };
    if (!best || (facts.population ?? 0) > (best.population ?? 0)) best = facts;
  }
  return best;
}

export async function fetchCityFacts(
  fetcher: Fetcher,
  area: Pick<Area, "latitude" | "longitude">,
  userAgent: string,
) {
  const strict = parseCityFacts(await sparql(fetcher, cityFactsQuery(area, true), userAgent));
  if (strict) return strict;
  return parseCityFacts(await sparql(fetcher, cityFactsQuery(area, false), userAgent));
}

export function monumentFactsQuery(ids: string[]) {
  const values = ids
    .filter((id) => /^Q\d+$/.test(id))
    .slice(0, MAX_ENRICH_BATCH)
    .map((id) => `wd:${id}`)
    .join(" ");
  return `SELECT ?item ?website ?heritageLabel ?inception ?image ?coord WHERE {
  VALUES ?item { ${values} }
  OPTIONAL { ?item wdt:P625 ?coord }
  OPTIONAL { ?item wdt:P856 ?website }
  OPTIONAL { ?item wdt:P1435 ?heritage }
  OPTIONAL { ?item wdt:P571 ?inception }
  OPTIONAL { ?item wdt:P18 ?image }
  SERVICE wikibase:label { bd:serviceParam wikibase:language "fr,en". }
}`;
}

export function parseMonumentFacts(bindings: Binding[]): Map<string, MonumentFacts> {
  const facts = new Map<string, MonumentFacts>();
  for (const binding of bindings) {
    const id = entityId(binding.item?.value);
    if (!id) continue;
    const current = facts.get(id) ?? {
      wikidataId: id,
      officialWebsite: null,
      heritage: [],
      inceptionYear: null,
      commonsImage: null,
      latitude: null,
      longitude: null,
    };
    const point = value(binding, "coord").match(/^Point\((-?[\d.]+) (-?[\d.]+)\)$/);
    if (point && current.latitude === null) {
      current.longitude = Number(point[1]);
      current.latitude = Number(point[2]);
    }
    current.officialWebsite ??= safeHttps(value(binding, "website"));
    const heritage = cleanText(value(binding, "heritageLabel"), 120);
    if (
      heritage &&
      !/^Q\d+$/.test(heritage) &&
      !/sans protection|no protection|not protected|aucune protection/i.test(heritage) &&
      !current.heritage.includes(heritage)
    )
      current.heritage.push(heritage);
    const year = value(binding, "inception").match(/^(-?\d{1,4})-/)?.[1];
    if (year && current.inceptionYear === null) current.inceptionYear = Number(year);
    const image = value(binding, "image").match(/Special:FilePath\/(.+)$/)?.[1];
    if (image && !current.commonsImage)
      current.commonsImage = `File:${decodeURIComponent(image).replace(/_/g, " ")}`;
    facts.set(id, current);
  }
  return facts;
}

export async function fetchMonumentFacts(fetcher: Fetcher, ids: string[], userAgent: string) {
  if (!ids.length) return new Map<string, MonumentFacts>();
  return parseMonumentFacts(await sparql(fetcher, monumentFactsQuery(ids), userAgent));
}

/**
 * L'identifiant Wikidata d'une fiche peut être erroné : on n'enrichit que si
 * l'élément Wikidata est situé à moins de 1 km de la fiche.
 */
export function monumentMatchesItem(
  facts: MonumentFacts,
  item: { latitude: number | null; longitude: number | null },
) {
  if (facts.latitude === null || facts.longitude === null) return false;
  if (item.latitude === null || item.longitude === null) return false;
  return (
    haversineKm(
      { lat: facts.latitude, lng: facts.longitude },
      { lat: item.latitude, lng: item.longitude },
    ) <= 1
  );
}

/** Tags ajoutés à une fiche du catalogue (jamais d'écrasement des données OSM). */
export function monumentTags(
  facts: MonumentFacts,
  existing: Record<string, unknown>,
  now = new Date(),
) {
  return {
    ...existing,
    wikidata_website: facts.officialWebsite,
    website: existing.website ?? facts.officialWebsite,
    heritage: facts.heritage.length ? facts.heritage.slice(0, 3) : null,
    inception_year: facts.inceptionYear,
    wikimedia_commons: existing.wikimedia_commons ?? facts.commonsImage,
    wikidata_license: WIKIDATA_LICENSE,
    wikidata_enriched_at: now.toISOString(),
  };
}
