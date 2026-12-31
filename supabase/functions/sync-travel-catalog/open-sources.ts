// Passage « sources ouvertes » de sync-travel-catalog (cron 05:25) :
// Wikidata (fiches de ville + enrichissement), Wikivoyage (fiches + guides
// pratiques) et flux RSS optionnels. Quotas par passage adaptés au
// Raspberry Pi, rotation des zones par source, requêtes en série avec pause,
// blocages admin respectés, journal d'erreurs dans catalog_sync_runs.

import {
  DATATOURISME_ENDPOINTS,
  DATATOURISME_PROVIDER,
  fetchDatatourisme,
  isImportable,
  indexOsm,
  mergeWithOsm,
  parsePoi,
  toCatalogRow,
} from "./connectors/datatourisme.ts";
import { fetchFeed, type RssFeed } from "./connectors/rss.ts";
import {
  type Area,
  blockKey,
  type CatalogRow,
  catalogUserAgent,
  cleanText,
  delay,
  type ExistingItem,
  type Fetcher,
  findDuplicate,
  addDaysIso,
} from "./connectors/shared.ts";
import {
  fetchCityFacts,
  fetchMonumentFacts,
  MAX_ENRICH_BATCH,
  monumentMatchesItem,
  monumentTags,
  WIKIDATA_LICENSE,
} from "./connectors/wikidata.ts";
import {
  fetchWikivoyagePage,
  WIKIVOYAGE_LICENSE,
  WIKIVOYAGE_LICENSE_URL,
  type WikivoyageLang,
  wikivoyageRows,
} from "./connectors/wikivoyage.ts";

export type SourceName =
  "openstreetmap" | "wikivoyage" | "wikidata" | "met_norway" | "tourism_rss" | "datatourisme";

export type SourceSetting = {
  source: SourceName;
  enabled: boolean;
  per_run_quota: number;
  config: Record<string, unknown>;
};

export type SourceError = { provider: string; area?: string; message: string };

type AreaWithState = Area & { source_state: Record<string, string> | null };

const DEFAULT_SETTINGS: Record<SourceName, SourceSetting> = {
  openstreetmap: { source: "openstreetmap", enabled: true, per_run_quota: 4, config: {} },
  wikivoyage: { source: "wikivoyage", enabled: true, per_run_quota: 2, config: {} },
  wikidata: { source: "wikidata", enabled: true, per_run_quota: 2, config: {} },
  met_norway: { source: "met_norway", enabled: false, per_run_quota: 0, config: {} },
  tourism_rss: { source: "tourism_rss", enabled: false, per_run_quota: 5, config: {} },
  datatourisme: { source: "datatourisme", enabled: false, per_run_quota: 2, config: {} },
};

// Plafonds durs, quel que soit le réglage admin (Pi 4 + politiques d'usage).
const HARD_LIMITS: Record<SourceName, number> = {
  openstreetmap: 6,
  wikivoyage: 4,
  wikidata: 4,
  met_norway: 0,
  tourism_rss: 10,
  // 3 points d'accès × 2 pages max par zone : ≤ 24 requêtes/passage (quota API 1 000/h).
  datatourisme: 4,
};

/** Réglages des sources ; valeurs par défaut si la migration n'est pas encore appliquée. */
export async function loadSourceSettings(db: any) {
  const settings = structuredClone(DEFAULT_SETTINGS);
  const { data, error } = await db
    .from("catalog_source_settings")
    .select("source,enabled,per_run_quota,config");
  if (error) return { settings, schemaReady: false };
  for (const row of (data ?? []) as SourceSetting[]) {
    if (!(row.source in settings)) continue;
    settings[row.source] = {
      source: row.source,
      enabled: Boolean(row.enabled),
      per_run_quota: Math.max(0, Math.min(HARD_LIMITS[row.source], Number(row.per_run_quota) || 0)),
      config: row.config ?? {},
    };
  }
  return { settings, schemaReady: true };
}

/** Zones à traiter pour une source : les moins récemment synchronisées d'abord. */
export function rotateAreas(areas: AreaWithState[], source: SourceName, quota: number) {
  return [...areas]
    .sort((a, b) => {
      const left = a.source_state?.[source] ?? "";
      const right = b.source_state?.[source] ?? "";
      return left.localeCompare(right);
    })
    .slice(0, Math.max(0, quota));
}

async function markArea(db: any, area: AreaWithState, source: SourceName, now: Date) {
  area.source_state = { ...(area.source_state ?? {}), [source]: now.toISOString() };
  await db
    .from("catalog_search_areas")
    .update({ source_state: area.source_state })
    .eq("id", area.id);
}

async function existingItemsForArea(db: any, area: Area): Promise<ExistingItem[]> {
  const { data } = await db
    .from("external_catalog_items")
    .select("id,provider,external_id,kind,title,latitude,longitude,tags,published,source_url")
    .eq("area_id", area.id)
    .in("provider", ["openstreetmap", "wikivoyage", "tourism-rss"])
    .limit(4000);
  return (data ?? []) as ExistingItem[];
}

/**
 * Déduplication : une fiche Wikivoyage ou RSS qui double un lieu OSM n'est
 * pas publiée (jamais supprimée) ; le lieu OSM reçoit le lien Wikivoyage.
 */
export function markDuplicates(rows: CatalogRow[], existing: ExistingItem[]) {
  const osm = existing.filter((item) => item.provider === "openstreetmap");
  const links: Array<{ target: ExistingItem; row: CatalogRow }> = [];
  for (const row of rows) {
    if (row.provider === "openstreetmap") continue;
    const duplicate = findDuplicate(row, osm);
    if (!duplicate) continue;
    row.published = false;
    row.tags = { ...row.tags, duplicate_of: `${duplicate.provider}:${duplicate.external_id}` };
    links.push({ target: duplicate, row });
  }
  return links;
}

/** Après un import OSM : masque les fiches ouvertes qui doublent désormais un lieu OSM. */
export async function linkOpenSourceDuplicates(db: any, area: Area) {
  const existing = await existingItemsForArea(db, area);
  const others = existing.filter(
    (item) => item.provider !== "openstreetmap" && (item as any).published !== false,
  );
  if (!others.length) return 0;
  const osm = existing.filter((item) => item.provider === "openstreetmap");
  let hidden = 0;
  for (const item of others) {
    const duplicate = findDuplicate({ ...item, tags: item.tags ?? {} }, osm);
    if (!duplicate) continue;
    await db
      .from("external_catalog_items")
      .update({
        published: false,
        tags: { ...(item.tags ?? {}), duplicate_of: `openstreetmap:${duplicate.external_id}` },
      })
      .eq("id", item.id);
    await addWikivoyageLink(db, duplicate, item, (item as any).source_url ?? undefined);
    hidden += 1;
  }
  return hidden;
}

async function addWikivoyageLink(
  db: any,
  target: ExistingItem,
  source: { provider: string; external_id: string },
  sourceUrl?: string,
) {
  if (source.provider !== "wikivoyage" || !target.id) return;
  const url = sourceUrl ?? null;
  await db
    .from("external_catalog_items")
    .update({
      tags: {
        ...(target.tags ?? {}),
        wikivoyage_url: url ?? target.tags?.wikivoyage_url ?? null,
        wikivoyage_id: `wikivoyage:${source.external_id}`,
      },
    })
    .eq("id", target.id);
}

async function upsertCatalogRows(db: any, rows: CatalogRow[], blocked: Set<string>) {
  const allowed = rows.filter((row) => !blocked.has(blockKey(row)));
  const deduped = Array.from(new Map(allowed.map((row) => [blockKey(row), row])).values());
  for (let index = 0; index < deduped.length; index += 100) {
    const { error } = await db
      .from("external_catalog_items")
      .upsert(deduped.slice(index, index + 100), { onConflict: "provider,external_id" });
    if (error) throw new Error(error.message);
  }
  return { imported: deduped.length, skipped: rows.length - allowed.length };
}

/** DATAtourisme ne couvre que la France (métropole et outre-mer). */
const FRENCH_CODES = new Set([
  "FR",
  "GP",
  "MQ",
  "GF",
  "RE",
  "YT",
  "PM",
  "BL",
  "MF",
  "NC",
  "PF",
  "WF",
]);
export function isFrenchArea(area: Pick<Area, "country" | "country_code">) {
  const code = cleanText(area.country_code, 4).toUpperCase();
  if (code) return FRENCH_CODES.has(code);
  return /^france$/i.test(cleanText(area.country, 60));
}

export type OpenSourcesResult = {
  imported: number;
  skipped: number;
  hiddenDuplicates: number;
  enriched: number;
  guides: number;
  facts: number;
  feeds: number;
  merged: number;
  errors: SourceError[];
  perSource: Record<
    string,
    { status: "success" | "partial" | "failed" | "skipped"; count: number }
  >;
};

export async function runOpenSources(
  db: any,
  options: {
    fetcher?: Fetcher;
    now?: Date;
    pauseMs?: number;
    settings: Record<SourceName, SourceSetting>;
    /**
     * « open-sources » (par défaut) : Wikidata, Wikivoyage, RSS, sans DATAtourisme.
     * « datatourisme » : DATAtourisme seul, dans son propre passage, car ses
     * réponses sont lentes et faisaient dépasser la durée autorisée par Edge
     * Runtime au passage commun (« wall clock duration reached », 31/12/2026).
     */
    only?: "open-sources" | "datatourisme";
    /** Horodatage (ms) : au-delà, DATAtourisme s'arrête proprement et reprend au passage suivant. */
    deadline?: number;
  },
): Promise<OpenSourcesResult> {
  const only = options.only ?? "open-sources";
  const timeLeft = () => !options.deadline || Date.now() < options.deadline;
  const fetcher: Fetcher = options.fetcher ?? ((url, init) => fetch(url, init));
  const now = options.now ?? new Date();
  const pause = () => delay(options.pauseMs ?? 1_200);
  const settings = options.settings;
  const contact =
    cleanText(settings.wikivoyage.config.contact ?? settings.wikidata.config.contact, 160) || null;
  const userAgent = catalogUserAgent(contact);
  const result: OpenSourcesResult = {
    imported: 0,
    skipped: 0,
    hiddenDuplicates: 0,
    enriched: 0,
    guides: 0,
    facts: 0,
    feeds: 0,
    merged: 0,
    errors: [],
    perSource: {},
  };
  const track = (source: string, ok: boolean, count = 0) => {
    const current = result.perSource[source] ?? { status: "skipped" as const, count: 0 };
    const status = ok
      ? current.status === "failed" || current.status === "partial"
        ? "partial"
        : "success"
      : current.status === "success" || current.status === "partial"
        ? "partial"
        : "failed";
    result.perSource[source] = { status, count: current.count + count };
  };

  const { data: blockRows } = await db
    .from("external_catalog_blocks")
    .select("provider,external_id");
  const blocked = new Set(
    ((blockRows ?? []) as any[]).map((row) => `${row.provider}:${row.external_id}`),
  );
  const { data: areaRows, error: areaError } = await db
    .from("catalog_search_areas")
    .select("id,city,country,country_code,iata_code,latitude,longitude,radius_m,source_state")
    .eq("enabled", true)
    .order("priority", { ascending: true })
    .limit(200);
  if (areaError) throw new Error(areaError.message);
  const areas: AreaWithState[] = ((areaRows ?? []) as any[]).map((area) => ({
    ...area,
    latitude: Number(area.latitude),
    longitude: Number(area.longitude),
    radius_m: Number(area.radius_m),
    source_state: area.source_state ?? {},
  }));

  // 1. Wikidata : fiche de ville (titres Wikivoyage, monnaie, langues, fuseau…).
  const factsByArea = new Map<string, { fr: string | null; en: string | null }>();
  if (only === "open-sources" && settings.wikidata.enabled) {
    for (const area of rotateAreas(areas, "wikidata", settings.wikidata.per_run_quota)) {
      try {
        const facts = await fetchCityFacts(fetcher, area, userAgent);
        if (facts) {
          const { error } = await db.from("catalog_area_facts").upsert(
            {
              area_id: area.id,
              wikidata_id: facts.wikidataId,
              label: facts.label,
              population: facts.population,
              currency: facts.currency,
              currency_code: facts.currencyCode,
              languages: facts.languages,
              timezones: facts.timezones,
              official_website: facts.officialWebsite,
              wikivoyage_titles: facts.wikivoyage,
              source_url: facts.sourceUrl,
              license: WIKIDATA_LICENSE,
              fetched_at: now.toISOString(),
              valid_until: addDaysIso(120, now),
            },
            { onConflict: "area_id" },
          );
          if (error) throw new Error(error.message);
          factsByArea.set(area.id, facts.wikivoyage);
          result.facts += 1;
        }
        track("wikidata", true, facts ? 1 : 0);
      } catch (error) {
        result.errors.push({
          provider: "wikidata",
          area: area.city,
          message: cleanText(error, 240),
        });
        track("wikidata", false);
      }
      await markArea(db, area, "wikidata", now);
      await pause();
    }
  }

  // 2. Wikivoyage : fiches Voir/Faire/Manger/Se loger + guides Aller/Circuler.
  if (only === "open-sources" && settings.wikivoyage.enabled) {
    const languages = (
      Array.isArray(settings.wikivoyage.config.languages)
        ? settings.wikivoyage.config.languages
        : ["fr", "en"]
    ).filter((lang): lang is WikivoyageLang => lang === "fr" || lang === "en");
    for (const area of rotateAreas(areas, "wikivoyage", settings.wikivoyage.per_run_quota)) {
      let titles = factsByArea.get(area.id) ?? null;
      if (!titles) {
        const { data } = await db
          .from("catalog_area_facts")
          .select("wikivoyage_titles")
          .eq("area_id", area.id)
          .maybeSingle();
        titles = (data?.wikivoyage_titles as { fr: string | null; en: string | null }) ?? null;
      }
      const existing = await existingItemsForArea(db, area);
      for (const lang of languages) {
        const title = titles?.[lang] ?? (lang === "fr" ? area.city : null);
        if (!title) continue;
        try {
          const page = await fetchWikivoyagePage(fetcher, lang, title, userAgent);
          if (!page) {
            track("wikivoyage", true);
            continue;
          }
          const { rows, guides } = wikivoyageRows(page, lang, area, now);
          const links = markDuplicates(rows, existing);
          const saved = await upsertCatalogRows(db, rows, blocked);
          result.imported += saved.imported;
          result.skipped += saved.skipped;
          result.hiddenDuplicates += links.length;
          for (const link of links)
            await addWikivoyageLink(db, link.target, link.row, link.row.source_url);
          for (const guide of guides) {
            const { error } = await db.from("catalog_area_guides").upsert(
              {
                area_id: area.id,
                lang,
                section: guide.section,
                heading: guide.heading,
                body: guide.text,
                page_title: page.title,
                source_url: guide.sourceUrl,
                history_url: `${page.url}${page.url.includes("?") ? "&" : "?"}action=history`,
                revision_id: page.revisionId,
                authors: lang === "fr" ? "Contributeurs Wikivoyage" : "Wikivoyage contributors",
                license: WIKIVOYAGE_LICENSE,
                license_url: WIKIVOYAGE_LICENSE_URL,
                fetched_at: now.toISOString(),
                valid_until: addDaysIso(40, now),
              },
              { onConflict: "area_id,lang,section" },
            );
            // Rubriques des fiches villes refusées par une base sans la migration
            // 20261229120000 : ignorées, sans bloquer « Aller » et « Circuler ».
            if (
              error &&
              guide.section !== "get_in" &&
              guide.section !== "get_around" &&
              /section_check/.test(error.message)
            )
              continue;
            if (error) throw new Error(error.message);
            result.guides += 1;
          }
          track("wikivoyage", true, saved.imported);
        } catch (error) {
          result.errors.push({
            provider: "wikivoyage",
            area: `${area.city} (${lang})`,
            message: cleanText(error, 240),
          });
          track("wikivoyage", false);
        }
        await pause();
      }
      await markArea(db, area, "wikivoyage", now);
    }
  }

  // 3. Wikidata : enrichissement des monuments qui portent un identifiant Wikidata.
  if (only === "open-sources" && settings.wikidata.enabled) {
    try {
      const staleBefore = new Date(now.getTime() - 60 * 86_400_000).toISOString();
      const { data: candidates, error } = await db
        .from("external_catalog_items")
        .select("id,latitude,longitude,tags")
        .eq("published", true)
        .eq("kind", "activity")
        .not("tags->>wikidata", "is", null)
        .or(`tags->>wikidata_enriched_at.is.null,tags->>wikidata_enriched_at.lt.${staleBefore}`)
        .limit(Math.min(MAX_ENRICH_BATCH, Number(settings.wikidata.config.enrich_batch) || 50));
      if (error) throw new Error(error.message);
      const items = (candidates ?? []) as Array<{
        id: string;
        latitude: number | null;
        longitude: number | null;
        tags: Record<string, unknown>;
      }>;
      const ids = Array.from(new Set(items.map((item) => String(item.tags.wikidata))));
      if (ids.length) {
        const facts = await fetchMonumentFacts(fetcher, ids, userAgent);
        for (const item of items) {
          const fact = facts.get(String(item.tags.wikidata));
          const matches = Boolean(fact && monumentMatchesItem(fact, item));
          const tags: Record<string, unknown> =
            fact && matches
              ? monumentTags(fact, item.tags, now)
              : { ...item.tags, wikidata_enriched_at: now.toISOString(), wikidata_mismatch: true };
          const { error: updateError } = await db
            .from("external_catalog_items")
            .update({ tags })
            .eq("id", item.id);
          if (updateError) throw new Error(updateError.message);
          if (matches) result.enriched += 1;
        }
      }
      track("wikidata", true, result.enriched);
    } catch (error) {
      result.errors.push({ provider: "wikidata", message: cleanText(error, 240) });
      track("wikidata", false);
    }
  }

  // 4. Flux RSS (optionnels, désactivés par défaut, fiches « à vérifier »).
  if (
    only === "open-sources" &&
    settings.tourism_rss.enabled &&
    settings.tourism_rss.per_run_quota > 0
  ) {
    const { data: feeds } = await db
      .from("catalog_rss_feeds")
      .select("id,url,title,author,license,license_url,area_id")
      .eq("enabled", true)
      .order("last_fetched_at", { ascending: true, nullsFirst: true })
      .limit(settings.tourism_rss.per_run_quota);
    for (const feed of (feeds ?? []) as RssFeed[]) {
      const area = areas.find((candidate) => candidate.id === feed.area_id) ?? null;
      let status = "success";
      let message: string | null = null;
      try {
        const rows = await fetchFeed(fetcher, feed, area, userAgent, now);
        if (area) markDuplicates(rows, await existingItemsForArea(db, area));
        const saved = await upsertCatalogRows(db, rows, blocked);
        result.imported += saved.imported;
        result.skipped += saved.skipped;
        result.feeds += 1;
        track("tourism_rss", true, saved.imported);
      } catch (error) {
        status = "failed";
        message = cleanText(error, 240);
        result.errors.push({ provider: "tourism_rss", area: feed.title, message });
        track("tourism_rss", false);
      }
      await db
        .from("catalog_rss_feeds")
        .update({ last_fetched_at: now.toISOString(), last_status: status, last_error: message })
        .eq("id", feed.id);
      await pause();
    }
  }

  // 5. DATAtourisme (France, désactivé par défaut, clé dans le coffre).
  if (
    only === "datatourisme" &&
    settings.datatourisme.enabled &&
    settings.datatourisme.per_run_quota > 0
  ) {
    const { data: apiKey, error: keyError } = await db.rpc("get_datatourisme_api_key");
    const key = typeof apiKey === "string" ? apiKey.trim() : "";
    if (keyError || !key) {
      result.errors.push({
        provider: "datatourisme",
        message: "Clé DATAtourisme absente du coffre (globelink_datatourisme_api_key).",
      });
      track("datatourisme", false);
    } else {
      const french = areas.filter(isFrenchArea);
      for (const area of rotateAreas(french, "datatourisme", settings.datatourisme.per_run_quota)) {
        if (!timeLeft()) break; // zone suivante au prochain passage
        let finished = true;
        try {
          const { data: osmRows } = await db
            .from("external_catalog_items")
            .select(
              "id,provider,external_id,kind,title,latitude,longitude,tags,description,opening_hours",
            )
            .eq("area_id", area.id)
            .eq("provider", "openstreetmap")
            .limit(4000);
          const osm = (osmRows ?? []) as Array<
            ExistingItem & { description: string | null; opening_hours: string | null }
          >;
          const osmIndex = indexOsm(osm);
          let imported = 0;
          let merged = 0;
          for (const endpoint of DATATOURISME_ENDPOINTS) {
            if (!timeLeft()) {
              finished = false;
              break;
            }
            const rows: CatalogRow[] = [];
            const objects = await fetchDatatourisme(fetcher, endpoint, area, {
              apiKey: key,
              userAgent,
              now,
              pause,
              deadline: options.deadline,
            });
            for (const raw of objects) {
              const poi = parsePoi(raw, now);
              if (!poi || !isImportable(poi, endpoint, now)) continue;
              const row = toCatalogRow(poi, endpoint, area, now);
              if (blocked.has(`${DATATOURISME_PROVIDER}:${row.external_id}`)) continue;
              const merge = mergeWithOsm(row, osmIndex);
              if (merge?.target.id) {
                if (blocked.has(`openstreetmap:${merge.target.external_id}`)) continue;
                const patch: Record<string, unknown> = { tags: merge.tags };
                if (merge.description) patch.description = merge.description;
                if (merge.openingHours) patch.opening_hours = merge.openingHours;
                const { error } = await db
                  .from("external_catalog_items")
                  .update(patch)
                  .eq("id", merge.target.id);
                if (error) throw new Error(error.message);
                merge.target.tags = merge.tags;
                merged += 1;
                continue;
              }
              rows.push(row);
            }
            // Enregistré après chaque type de fiches : un arrêt n'efface pas le travail fait.
            const saved = await upsertCatalogRows(db, rows, blocked);
            imported += saved.imported;
            result.imported += saved.imported;
            result.skipped += saved.skipped;
            if (timeLeft()) await pause();
          }
          result.merged += merged;
          track("datatourisme", true, imported + merged);
        } catch (error) {
          // Le message ne contient jamais la clé (envoyée en en-tête uniquement).
          result.errors.push({
            provider: "datatourisme",
            area: area.city,
            message: cleanText(error, 240),
          });
          track("datatourisme", false);
        }
        // Zone interrompue par la limite de temps : pas marquée, elle repasse en tête.
        if (finished) await markArea(db, area, "datatourisme", now);
      }
    }
  }

  if (only === "open-sources") await db.rpc("cleanup_weather_forecast_cache");
  return result;
}

/** Met à jour l'état visible dans Administration > Catalogue web. */
export async function saveSourceStatuses(db: any, result: OpenSourcesResult, now = new Date()) {
  for (const [source, state] of Object.entries(result.perSource)) {
    const lastError = result.errors.find((error) => error.provider === source)?.message ?? null;
    await db
      .from("catalog_source_settings")
      .update({ last_run_at: now.toISOString(), last_status: state.status, last_error: lastError })
      .eq("source", source);
  }
}
