import { describe, expect, it, vi } from "vitest";
import {
  loadSourceSettings,
  markDuplicates,
  rotateAreas,
  runOpenSources,
  saveSourceStatuses,
} from "./open-sources.ts";
import { FakeDb } from "./testing/fake-db.ts";

const NOW = new Date("2026-12-01T05:25:00Z");

const lisbon = {
  id: "area-lis",
  city: "Lisbonne",
  country: "Portugal",
  country_code: "PT",
  iata_code: "LIS",
  latitude: 38.7223,
  longitude: -9.1393,
  radius_m: 8000,
  enabled: true,
  priority: 1,
  source_state: { wikivoyage: "2026-11-01T00:00:00Z", wikidata: "2026-11-01T00:00:00Z" },
};
const porto = {
  ...lisbon,
  id: "area-opo",
  city: "Porto",
  latitude: 41.15,
  longitude: -8.61,
  source_state: { wikivoyage: "2026-11-30T00:00:00Z", wikidata: "2026-11-30T00:00:00Z" },
};

const WIKITEXT = `== Aller ==
L'aéroport Humberto Delgado est relié au centre par le métro (ligne rouge).
== Voir ==
* {{voir | nom=Tour de Belém | lat=38.6917 | long=-9.2161 | wikidata=Q208503 | prix=8 € }}
* {{voir | nom=Musée bloqué | lat=38.70 | long=-9.15 }}
== Manger ==
* {{manger | nom=Pastéis de Belém | lat=38.6975 | long=-9.2032 }}
`;

function wikivoyageResponse(title: string) {
  return {
    query: {
      pages: [
        {
          pageid: 99,
          title,
          fullurl: `https://fr.wikivoyage.org/wiki/${title}`,
          revisions: [
            { revid: 5, timestamp: "2026-11-20T00:00:00Z", slots: { main: { content: WIKITEXT } } },
          ],
        },
      ],
    },
  };
}

const cityBindings = {
  results: {
    bindings: [
      {
        city: { value: "http://www.wikidata.org/entity/Q597" },
        cityLabel: { value: "Lisbonne" },
        population: { value: "545796" },
        currencyCode: { value: "EUR" },
        frwv: { value: "https://fr.wikivoyage.org/wiki/Lisbonne" },
      },
    ],
  },
};

const monumentBindings = {
  results: {
    bindings: [
      {
        item: { value: "http://www.wikidata.org/entity/Q208503" },
        coord: { value: "Point(-9.216 38.6916)" },
        heritageLabel: { value: "patrimoine mondial" },
      },
    ],
  },
};

function fakeFetcher() {
  return vi.fn(async (url: string, init?: RequestInit) => {
    const host = new URL(url).hostname;
    if (host === "fr.wikivoyage.org") {
      const title = new URL(url).searchParams.get("titles") ?? "";
      return new Response(JSON.stringify(wikivoyageResponse(title)));
    }
    if (host === "en.wikivoyage.org")
      return new Response(JSON.stringify({ query: { pages: [{ missing: true }] } }));
    if (host === "query.wikidata.org") {
      const query = new URLSearchParams(String(init?.body)).get("query") ?? "";
      return new Response(
        JSON.stringify(query.includes("VALUES ?item") ? monumentBindings : cityBindings),
      );
    }
    return new Response("", { status: 404 });
  });
}

function seed() {
  return new FakeDb({
    catalog_search_areas: [lisbon, porto],
    external_catalog_blocks: [{ provider: "wikivoyage", external_id: "fr:99:musee-bloque" }],
    external_catalog_items: [
      {
        id: "osm-1",
        provider: "openstreetmap",
        external_id: "way/1",
        kind: "activity",
        title: "Torre de Belém",
        latitude: 38.6916,
        longitude: -9.216,
        published: true,
        area_id: "area-lis",
        tags: { wikidata: "Q208503" },
      },
    ],
  });
}

describe("orchestration des sources ouvertes", () => {
  it("traite d'abord les zones les moins récemment synchronisées", () => {
    expect(rotateAreas([porto, lisbon], "wikivoyage", 1).map((area) => area.id)).toEqual([
      "area-lis",
    ]);
    expect(rotateAreas([porto, lisbon], "wikivoyage", 0)).toEqual([]);
  });

  it("plafonne les quotas même si l'admin demande davantage", async () => {
    const db = new FakeDb({
      catalog_source_settings: [
        { source: "wikivoyage", enabled: true, per_run_quota: 50, config: {} },
      ],
    });
    const { settings, schemaReady } = await loadSourceSettings(db);
    expect(schemaReady).toBe(true);
    expect(settings.wikivoyage.per_run_quota).toBe(4);
    expect(settings.met_norway.enabled).toBe(false);
    expect(settings.tourism_rss.enabled).toBe(false);
  });

  it("masque un doublon sans le supprimer", () => {
    const rows = [
      {
        provider: "wikivoyage",
        external_id: "fr:1:a",
        kind: "activity" as const,
        title: "Torre de Belem",
        latitude: 38.6917,
        longitude: -9.2161,
        tags: {},
        published: true,
      },
    ] as any[];
    const links = markDuplicates(rows, [
      {
        provider: "openstreetmap",
        external_id: "way/1",
        kind: "activity",
        title: "Torre de Belém",
        latitude: 38.6916,
        longitude: -9.216,
      },
    ]);
    expect(links).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      published: false,
      tags: { duplicate_of: "openstreetmap:way/1" },
    });
  });

  it("remplit le catalogue d'une ville test en respectant blocages, doublons et quotas", async () => {
    const db = seed();
    const fetcher = fakeFetcher();
    const { settings } = await loadSourceSettings(new FakeDb());
    settings.wikidata.per_run_quota = 1;
    settings.wikivoyage.per_run_quota = 1;
    const result = await runOpenSources(db, { fetcher, now: NOW, pauseMs: 0, settings });

    expect(result.errors).toEqual([]);
    expect(result.facts).toBe(1);
    expect(db.rows("catalog_area_facts")[0]).toMatchObject({
      area_id: "area-lis",
      currency_code: "EUR",
      license: "CC0 1.0",
    });

    const items = db.rows("external_catalog_items").filter((row) => row.provider === "wikivoyage");
    expect(items.map((row) => row.external_id).sort()).toEqual([
      "fr:99:pasteis-de-belem",
      "fr:99:tour-de-belem",
    ]);
    expect(items.find((row) => row.external_id === "fr:99:tour-de-belem")).toMatchObject({
      published: false,
    });
    expect(result.skipped).toBe(1);

    const osm = db.rows("external_catalog_items").find((row) => row.id === "osm-1")!;
    expect(osm.tags).toMatchObject({
      wikivoyage_id: "wikivoyage:fr:99:tour-de-belem",
      heritage: ["patrimoine mondial"],
      wikidata_license: "CC0 1.0",
    });
    expect(result.enriched).toBe(1);

    const guides = db.rows("catalog_area_guides");
    expect(guides).toHaveLength(1);
    expect(guides[0]).toMatchObject({ section: "get_in", license: "CC BY-SA 4.0" });

    // Porto n'a pas été traité (quota 1) ; Lisbonne est marquée pour la rotation.
    const areas = db.rows("catalog_search_areas");
    expect(areas.find((area) => area.id === "area-lis")!.source_state.wikivoyage).toBe(
      NOW.toISOString(),
    );
    expect(areas.find((area) => area.id === "area-opo")!.source_state.wikivoyage).toBe(
      "2026-11-30T00:00:00Z",
    );

    // Aucun appel à MET Norway ni aux flux RSS (désactivés par défaut).
    const hosts = fetcher.mock.calls.map(([url]) => new URL(url).hostname);
    expect(
      hosts.every((host) =>
        ["fr.wikivoyage.org", "en.wikivoyage.org", "query.wikidata.org"].includes(host),
      ),
    ).toBe(true);
    expect(db.rpcCalls).toContain("cleanup_weather_forecast_cache");

    // Chaque requête porte le User-Agent identifiable.
    for (const [, init] of fetcher.mock.calls) {
      expect(new Headers(init?.headers).get("User-Agent")).toMatch(/^GlobeLinkCatalogBot\//);
    }
  });

  it("journalise l'erreur d'une source sans bloquer les autres", async () => {
    const db = seed();
    const fetcher = vi.fn(async (url: string, init?: RequestInit) => {
      if (new URL(url).hostname === "query.wikidata.org") return new Response("", { status: 500 });
      return fakeFetcher()(url, init);
    });
    const { settings } = await loadSourceSettings(new FakeDb());
    settings.wikidata.per_run_quota = 1;
    settings.wikivoyage.per_run_quota = 1;
    const result = await runOpenSources(db, { fetcher, now: NOW, pauseMs: 0, settings });
    expect(result.perSource.wikidata.status).toBe("failed");
    expect(result.perSource.wikivoyage.status).toBe("success");
    expect(result.errors[0]).toMatchObject({ provider: "wikidata", area: "Lisbonne" });

    db.rows("catalog_source_settings").push({ source: "wikidata" }, { source: "wikivoyage" });
    await saveSourceStatuses(db, result, NOW);
    expect(
      db.rows("catalog_source_settings").find((row) => row.source === "wikidata"),
    ).toMatchObject({
      last_status: "failed",
    });
  });
});
