import { createServerFn } from "@tanstack/react-start";
import { WORLD_MAP_HUBS } from "./world-map-hubs";
import { rowToHit, type SearchCatalogRow } from "./search/catalog-search";

export type DailyDiscoveryItem = {
  kind: "destination" | "activity" | "deal" | "news";
  title: string;
  summary: string;
  sourceTitle: string;
  sourceUrl: string;
};

export type DailyDiscovery = {
  date: string;
  generatedAt: string;
  isLive: boolean;
  items: DailyDiscoveryItem[];
};

const DAY_MS = 86_400_000;
const BUILD_TIMEOUT_MS = 12 * 60_000;
let localRefreshPromise: Promise<DailyDiscovery | null> | null = null;

function clean(value: unknown, max: number) {
  return (
    String(value ?? "")
      .normalize("NFKC")
      // eslint-disable-next-line no-control-regex -- non-printable catalog input is intentionally removed
      .replace(/[\u0000-\u001F\u007F]/g, " ")
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, max)
  );
}

function todayUtc() {
  return new Date().toISOString().slice(0, 10);
}

function seededPick<T>(items: readonly T[], seed: string, count: number) {
  let state = 0;
  for (const char of seed) state = (state * 31 + char.charCodeAt(0)) >>> 0;
  const pool = [...items];
  const picked: T[] = [];
  while (pool.length && picked.length < count) {
    state = (state * 1_103_515_245 + 12_345) >>> 0;
    picked.push(pool.splice(state % pool.length, 1)[0]);
  }
  return picked;
}

/**
 * Radar du jour construit uniquement à partir du catalogue GlobeLink (sources
 * ouvertes) : aucune recherche web payante, aucune IA, aucun prix garanti.
 */
export async function buildCatalogDiscoveryItems(
  db: any,
  date: string,
): Promise<DailyDiscoveryItem[]> {
  const items: DailyDiscoveryItem[] = [];
  const now = new Date(`${date}T12:00:00Z`);
  const hubs = seededPick(WORLD_MAP_HUBS, date, 3);
  for (const hub of hubs) {
    const { data } = await db.rpc("search_catalog", {
      p_city: hub.city,
      p_latitude: hub.lat,
      p_longitude: hub.lng,
      p_radius_km: 15,
      p_kinds: ["activity"],
      p_limit: 6,
    });
    const hits = (Array.isArray(data) ? (data as SearchCatalogRow[]) : []).map((row) =>
      rowToHit(row, now),
    );
    items.push({
      kind: "destination",
      title: `${hub.city}, ${hub.country}`,
      summary: hits.length
        ? `${hits.length} lieu${hits.length > 1 ? "x" : ""} à découvrir dans le catalogue GlobeLink, dont ${hits[0].item.title}.`
        : "Destination à explorer sur la carte GlobeLink ; le catalogue s'enrichit chaque nuit.",
      sourceTitle: "OpenStreetMap",
      sourceUrl: `https://www.openstreetmap.org/search?query=${encodeURIComponent(`${hub.city}, ${hub.country}`)}`,
    });
    const best = hits.find((hit) => hit.attribution.sourceUrl);
    if (best?.attribution.sourceUrl)
      items.push({
        kind: "activity",
        title: clean(best.item.title, 110),
        summary: clean(
          `${best.item.category ?? "Lieu"} à ${hub.city}. Horaires et tarifs indicatifs, à vérifier auprès de la source.`,
          240,
        ),
        sourceTitle: `${best.attribution.sourceLabel} · ${best.attribution.license}`,
        sourceUrl: best.attribution.sourceUrl,
      });
  }
  const { data: deals } = await db.rpc("search_catalog", { p_kinds: ["deal"], p_limit: 4 });
  for (const row of (Array.isArray(deals) ? (deals as SearchCatalogRow[]) : []).slice(0, 2)) {
    const hit = rowToHit(row, now);
    if (!hit.attribution.sourceUrl) continue;
    items.push({
      kind: "deal",
      title: clean(hit.item.title, 110),
      summary:
        "Piste à vérifier : le prix et la disponibilité ne sont jamais garantis et peuvent avoir changé.",
      sourceTitle: hit.attribution.sourceLabel,
      sourceUrl: hit.attribution.sourceUrl,
    });
  }
  return items.slice(0, 8);
}

async function buildSnapshot(): Promise<DailyDiscovery | null> {
  const date = todayUtc();
  let db: any;
  try {
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    db = supabaseAdmin as any;
  } catch {
    return null;
  }

  // Best-effort retention cleanup; failure must never break the homepage.
  await db.rpc("cleanup_old_daily_discovery_snapshots").then(
    () => undefined,
    () => undefined,
  );

  const { data: existing } = await db
    .from("daily_discovery_snapshots")
    .select("snapshot_date, generated_at, status, payload")
    .eq("snapshot_date", date)
    .maybeSingle();

  if (existing?.status === "ready" && Array.isArray(existing.payload?.items)) {
    return {
      date: existing.snapshot_date,
      generatedAt: existing.generated_at,
      isLive: true,
      items: existing.payload.items,
    };
  }

  const generatedAt = new Date().toISOString();
  const age = existing?.generated_at ? Date.now() - new Date(existing.generated_at).getTime() : 0;
  const staleBuild = existing?.status === "building" && age > BUILD_TIMEOUT_MS;
  const retryFailed = existing?.status === "failed" && age > 30 * 60_000;

  if (!existing) {
    const { error } = await db.from("daily_discovery_snapshots").insert({
      snapshot_date: date,
      generated_at: generatedAt,
      status: "building",
      payload: { items: [] },
    });
    if (error) {
      const { data: concurrent } = await db
        .from("daily_discovery_snapshots")
        .select("snapshot_date, generated_at, status, payload")
        .eq("snapshot_date", date)
        .maybeSingle();
      if (concurrent?.status === "ready")
        return {
          date,
          generatedAt: concurrent.generated_at,
          isLive: true,
          items: concurrent.payload?.items ?? [],
        };
      return null;
    }
  } else if (staleBuild || retryFailed) {
    await db
      .from("daily_discovery_snapshots")
      .update({ generated_at: generatedAt, status: "building" })
      .eq("snapshot_date", date);
  } else {
    return null;
  }

  try {
    const items = await buildCatalogDiscoveryItems(db, date);
    if (items.length < 3) throw new Error("Catalogue insuffisant pour le radar du jour");
    const snapshot: DailyDiscovery = {
      date,
      generatedAt: new Date().toISOString(),
      isLive: true,
      items,
    };
    await db
      .from("daily_discovery_snapshots")
      .update({
        generated_at: snapshot.generatedAt,
        status: "ready",
        source_count: items.length,
        payload: { items },
      })
      .eq("snapshot_date", date);
    return snapshot;
  } catch {
    await db
      .from("daily_discovery_snapshots")
      .update({ status: "failed", generated_at: new Date().toISOString() })
      .eq("snapshot_date", date);
    return null;
  }
}

/**
 * Returns one server-curated snapshot per UTC day. It never accepts arbitrary
 * user input, so visitors cannot turn this endpoint into a general web-search
 * proxy. When external services are not configured, the UI keeps its local,
 * deterministic daily rotation instead of breaking.
 */
export const getDailyDiscovery = createServerFn({ method: "GET" }).handler(async () => {
  if (!localRefreshPromise) {
    localRefreshPromise = buildSnapshot().finally(() => {
      setTimeout(
        () => {
          localRefreshPromise = null;
        },
        Math.min(DAY_MS, 15 * 60_000),
      );
    });
  }
  return localRefreshPromise;
});
