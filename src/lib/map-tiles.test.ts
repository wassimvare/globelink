import { describe, expect, it } from "vitest";
import {
  MAP_TILE_ATTRIBUTION,
  MAP_TILE_MAX_ZOOM,
  MAP_TILE_POLICY_OPTIONS,
  MAP_TILE_URL,
  OSM_TILE_URL,
  resolveMapTileConfig,
} from "./map-tiles";

describe("map tile configuration", () => {
  it("utilise par défaut les tuiles OpenStreetMap sans clé ni Google", () => {
    expect(MAP_TILE_URL).toBe("https://tile.openstreetmap.org/{z}/{x}/{y}.png");
    expect(MAP_TILE_URL).not.toMatch(/google|cartocdn/i);
    expect(MAP_TILE_URL).not.toMatch(/api[_-]?key|access[_-]?token|\?key=/i);
  });

  it("garde l'attribution ODbL et une zone de zoom supportée", () => {
    expect(MAP_TILE_ATTRIBUTION).toContain("OpenStreetMap");
    expect(MAP_TILE_ATTRIBUTION).toContain("ODbL");
    expect(MAP_TILE_MAX_ZOOM).toBe(19);
    expect(MAP_TILE_POLICY_OPTIONS.keepBuffer).toBeLessThanOrEqual(2);
  });

  it("accepte un autre fournisseur configuré, mais refuse une URL avec clé", () => {
    expect(
      resolveMapTileConfig({
        VITE_MAP_TILE_URL: "https://tiles.example.org/{z}/{x}/{y}.png",
        VITE_MAP_TILE_ATTRIBUTION: "© Exemple",
        VITE_MAP_TILE_MAX_ZOOM: "18",
      }),
    ).toEqual({
      url: "https://tiles.example.org/{z}/{x}/{y}.png",
      attribution: "© Exemple",
      maxZoom: 18,
    });
    expect(
      resolveMapTileConfig({ VITE_MAP_TILE_URL: "https://t.example.org/{z}/{x}/{y}.png?key=abc" })
        .url,
    ).toBe(OSM_TILE_URL);
  });
});
