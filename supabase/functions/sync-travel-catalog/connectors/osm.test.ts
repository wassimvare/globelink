import { describe, expect, it, vi } from "vitest";
import { fetchOsmArea, osmKind, osmRows, overpassQuery } from "./osm.ts";

const area = {
  id: "area-1",
  city: "Lisbonne",
  country: "Portugal",
  country_code: "PT",
  iata_code: "LIS",
  latitude: 38.7223,
  longitude: -9.1393,
  radius_m: 3000,
};

describe("connecteur OpenStreetMap", () => {
  it("classe les lieux, y compris patrimoine et nature", () => {
    expect(osmKind({ amenity: "restaurant" })?.kind).toBe("restaurant");
    expect(osmKind({ tourism: "hotel" })?.kind).toBe("hotel");
    expect(osmKind({ historic: "castle" })).toEqual({ kind: "activity", category: "patrimoine" });
    expect(osmKind({ natural: "beach" })?.category).toBe("nature");
    expect(osmKind({ shop: "bakery" })).toBeNull();
  });

  it("limite la requête Overpass (délai, taille, nombre de résultats)", () => {
    const query = overpassQuery(area);
    expect(query).toContain("[timeout:25]");
    expect(query).toContain("around:3000,38.72230,-9.13930");
    expect(query).toMatch(/out center 300/);
  });

  it("garde le slug historique et enrichit les tags (horaires, accessibilité, cuisine)", () => {
    const rows = osmRows(
      [
        {
          type: "node",
          id: 42,
          lat: 38.71,
          lon: -9.14,
          tags: {
            name: "Cervejaria Ramiro",
            "name:en": "Ramiro",
            amenity: "restaurant",
            cuisine: "seafood",
            wheelchair: "limited",
            opening_hours: "Tu-Su 12:00-24:00",
            website: "www.cervejariaramiro.pt",
          },
        },
        {
          type: "way",
          id: 7,
          center: { lat: 38.69, lon: -9.21 },
          tags: { name: "Praia", natural: "beach", fee: "no" },
        },
        { type: "node", id: 8, lat: 0, lon: 0, tags: { name: "Sans position", amenity: "cafe" } },
      ],
      area,
      new Date("2026-12-01T00:00:00Z"),
    );
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({
      external_id: "node/42",
      slug: "cervejaria-ramiro-osm-node-42",
      opening_hours: "Tu-Su 12:00-24:00",
      booking_url: "https://www.cervejariaramiro.pt/",
      source_url: "https://www.openstreetmap.org/node/42",
    });
    expect(rows[0].tags).toMatchObject({
      cuisine: "seafood",
      wheelchair: "limited",
      keywords: "Ramiro",
      osm_license: "ODbL",
    });
    expect(rows[1].price_text).toContain("à vérifier");
  });

  it("signale une erreur d'exécution Overpass au lieu de vider la zone", async () => {
    const fetcher = vi
      .fn()
      .mockResolvedValue(
        new Response(JSON.stringify({ elements: [], remark: "runtime error: Query timed out" })),
      );
    await expect(fetchOsmArea(fetcher, area, "UA")).rejects.toThrow(/Overpass/);
  });
});
