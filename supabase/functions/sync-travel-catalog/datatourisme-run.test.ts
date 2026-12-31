import { describe, expect, it, vi } from "vitest";
import { EVENTS, LYON, PLACES } from "./testing/datatourisme-fixtures.ts";
import { isFrenchArea, loadSourceSettings, runOpenSources } from "./open-sources.ts";
import { FakeDb } from "./testing/fake-db.ts";

const NOW = new Date("2026-12-27T05:25:00Z");

function seed() {
  const db = new FakeDb({
    catalog_search_areas: [
      { ...LYON, enabled: true, priority: 1, source_state: {} },
      {
        id: "area-lis",
        city: "Lisbonne",
        country: "Portugal",
        country_code: "PT",
        iata_code: "LIS",
        latitude: 38.72,
        longitude: -9.14,
        radius_m: 8000,
        enabled: true,
        priority: 2,
        source_state: {},
      },
    ],
    catalog_source_settings: [
      { source: "openstreetmap", enabled: false, per_run_quota: 0, config: {} },
      { source: "wikivoyage", enabled: false, per_run_quota: 0, config: {} },
      { source: "wikidata", enabled: false, per_run_quota: 0, config: {} },
      { source: "datatourisme", enabled: true, per_run_quota: 2, config: { store_photos: true } },
    ],
    external_catalog_blocks: [
      { provider: "datatourisme", external_id: "11111111-aaaa-4bbb-8ccc-000000000002" },
    ],
    external_catalog_items: [
      {
        id: "osm-1",
        provider: "openstreetmap",
        external_id: "way/42",
        kind: "activity",
        title: "Musée des Beaux-Arts",
        latitude: 45.76712,
        longitude: 4.83378,
        area_id: "area-lyon",
        published: true,
        description: null,
        opening_hours: null,
        tags: { tourism: "museum" },
      },
    ],
  });
  return db;
}

function api() {
  return vi.fn(async (url: string) => {
    const path = new URL(url).pathname;
    if (path.endsWith("/placeOfInterest")) return new Response(JSON.stringify(PLACES));
    if (path.endsWith("/entertainmentAndEvent")) return new Response(JSON.stringify(EVENTS));
    return new Response(JSON.stringify({ objects: [], meta: { next: null } }));
  });
}

describe("passage DATAtourisme", () => {
  it("importe, fusionne avec OSM, respecte les blocages et ignore les événements passés", async () => {
    const db = seed();
    db.rpcResults.get_datatourisme_api_key = "cle-de-test-123";
    const fetcher = api();
    const { settings } = await loadSourceSettings(db);
    const result = await runOpenSources(db, {
      fetcher,
      now: NOW,
      pauseMs: 0,
      settings,
      only: "datatourisme",
    });

    // Lisbonne n'est pas en France : aucune requête pour elle.
    expect(fetcher.mock.calls.every(([url]) => String(url).includes("45.76400"))).toBe(true);
    expect(fetcher).toHaveBeenCalledTimes(3);

    const items = db.rows("external_catalog_items");
    const imported = items
      .filter((item) => item.provider === "datatourisme")
      .map((item) => item.title);
    expect(imported.sort()).toEqual(["Marché de Noël", "Visite guidée des traboules"]);
    // Bloqué par l'admin, doublon fusionné, hébergement, événement passé : absents.
    expect(imported).not.toContain("Musée Miniature et Cinéma");
    expect(imported).not.toContain("Musée des Beaux-Arts de Lyon");
    expect(imported).not.toContain("Fête des Lumières (édition passée)");

    const osm = items.find((item) => item.id === "osm-1")!;
    expect(osm.description).toBe("Un des plus grands musées d'Europe.");
    expect(osm.tags).toMatchObject({
      tourism: "museum",
      datatourisme_uuid: "11111111-aaaa-4bbb-8ccc-000000000003",
      datatourisme_image_license: "CC BY-SA 4.0",
    });
    expect(result.merged).toBe(1);
    expect(result.perSource.datatourisme).toEqual({ status: "success", count: 3 });
    expect(
      db.rows("catalog_search_areas").find((area) => area.id === "area-lyon")?.source_state,
    ).toHaveProperty("datatourisme");
  });

  it("sans clé dans le coffre : erreur journalisée, aucune requête", async () => {
    const db = seed();
    const fetcher = api();
    const { settings } = await loadSourceSettings(db);
    const result = await runOpenSources(db, {
      fetcher,
      now: NOW,
      pauseMs: 0,
      settings,
      only: "datatourisme",
    });
    expect(fetcher).not.toHaveBeenCalled();
    expect(result.errors[0]).toMatchObject({ provider: "datatourisme" });
    expect(result.errors[0].message).toContain("globelink_datatourisme_api_key");
  });

  it("passage commun des sources ouvertes : DATAtourisme n'y est plus appelé", async () => {
    const db = seed();
    db.rpcResults.get_datatourisme_api_key = "cle-de-test-123";
    const fetcher = api();
    const { settings } = await loadSourceSettings(db);
    const result = await runOpenSources(db, { fetcher, now: NOW, pauseMs: 0, settings });
    expect(fetcher.mock.calls.some(([url]) => String(url).includes("api.datatourisme.fr"))).toBe(
      false,
    );
    expect(result.perSource.datatourisme).toBeUndefined();
  });

  it("limite de temps dépassée : aucune requête, zone non marquée (reprise au passage suivant)", async () => {
    const db = seed();
    db.rpcResults.get_datatourisme_api_key = "cle-de-test-123";
    const fetcher = api();
    const { settings } = await loadSourceSettings(db);
    await runOpenSources(db, {
      fetcher,
      now: NOW,
      pauseMs: 0,
      settings,
      only: "datatourisme",
      deadline: Date.now() - 1,
    });
    expect(fetcher).not.toHaveBeenCalled();
    expect(
      db.rows("catalog_search_areas").find((area) => area.id === "area-lyon")?.source_state,
    ).not.toHaveProperty("datatourisme");
  });

  it("désactivé par défaut", async () => {
    const db = new FakeDb();
    const { settings } = await loadSourceSettings(db);
    expect(settings.datatourisme.enabled).toBe(false);
    expect(isFrenchArea({ country: "France", country_code: "FR" })).toBe(true);
    expect(isFrenchArea({ country: "Réunion", country_code: "RE" })).toBe(true);
    expect(isFrenchArea({ country: "Belgique", country_code: "BE" })).toBe(false);
  });
});
