import { describe, expect, it, vi } from "vitest";
import {
  catalogUrl,
  fetchDatatourisme,
  isImportable,
  mergeWithOsm,
  openRights,
  parsePoi,
  photoFromPoi,
  toCatalogRow,
} from "./datatourisme.ts";
import type { ExistingItem } from "./shared.ts";
import { EVENTS, LYON, media, PLACES } from "../testing/datatourisme-fixtures.ts";

const NOW = new Date("2026-12-27T05:25:00Z");

describe("droits des photos", () => {
  it("n'accepte que des droits ouverts déclarés explicitement", () => {
    expect(openRights("Licence Ouverte Etalab")?.license).toBe("Licence Ouverte 2.0");
    expect(openRights("CC BY-SA 3.0")?.license).toBe("CC BY-SA 3.0");
    expect(openRights("Creative Commons Attribution")?.license).toBe("CC BY 4.0");
    expect(openRights("CC0")?.license).toBe("CC0 1.0");
    for (const closed of [
      "© Musée - tous droits réservés",
      "Libre de droits",
      "CC BY-NC 4.0",
      "CC BY-ND",
      "",
      "Crédit OT",
    ])
      expect(openRights(closed), closed).toBeNull();
  });

  it("refuse une photo hors période de droits ou sans crédit", () => {
    const base = { uuid: "u", label: "x" };
    expect(
      photoFromPoi(
        {
          ...base,
          hasMainRepresentation: media("CC BY 4.0", "A", { rightsEndDate: "2026-06-30" }),
        },
        NOW,
      ).rejected,
    ).toBe("rights-period");
    expect(
      photoFromPoi({ ...base, hasMainRepresentation: media("CC BY 4.0", null) }, NOW).rejected,
    ).toBe("credit");
    expect(
      photoFromPoi({ ...base, hasMainRepresentation: media("CC0", null) }, NOW).photo?.credit,
    ).toBe("Domaine public");
  });
});

describe("normalisation DATAtourisme", () => {
  const poi = (index: number, source = PLACES) => parsePoi(source.objects[index] as any, NOW)!;

  it("activité avec photo libre : fiche complète, crédit et licence conservés, aucune image distante", () => {
    const row = toCatalogRow(poi(0), "placeOfInterest", LYON, NOW);
    expect(row).toMatchObject({
      provider: "datatourisme",
      kind: "activity",
      title: "Visite guidée des traboules",
      category: "patrimoine",
      city: "Lyon",
      image_url: null,
      source_url: "https://data.datatourisme.fr/13/11111111-aaaa-4bbb-8ccc-000000000001",
      opening_hours: "Tous les jours 10h-18h",
    });
    expect(row.tags).toMatchObject({
      datatourisme_image_url: "https://static.example-tourisme.fr/photos/visite.jpg",
      datatourisme_image_credit: "Office de tourisme / J. Martin",
      datatourisme_image_license: "Licence Ouverte 2.0",
      datatourisme_publisher: "ONLYLYON Tourisme",
      datatourisme_license: "Licence Ouverte 2.0",
      website: "https://www.visiterlyon.com/",
    });
  });

  it("photo sans droits ouverts : fiche importée, sans photo", () => {
    const row = toCatalogRow(poi(1), "placeOfInterest", LYON, NOW);
    expect(row.tags.datatourisme_image_url).toBeUndefined();
    expect(row.tags.datatourisme_photo_rejected).toBe("rights");
    expect(row.category).toBe("musee");
  });

  it("ignore hébergements et événements passés ; garde les événements à venir avec leurs dates", () => {
    expect(isImportable(poi(3), "placeOfInterest", NOW)).toBe(false);
    expect(isImportable(poi(0, EVENTS), "entertainmentAndEvent", NOW)).toBe(false);
    const upcoming = poi(1, EVENTS);
    expect(isImportable(upcoming, "entertainmentAndEvent", NOW)).toBe(true);
    const row = toCatalogRow(upcoming, "entertainmentAndEvent", LYON, NOW);
    expect(row.tags).toMatchObject({
      datatourisme_event_start: "2026-11-27",
      datatourisme_event_end: "2026-12-31",
      event: "yes",
    });
    expect(row.valid_until).toBe("2026-12-31T23:59:59.000Z");
  });

  it("doublon OSM : fusion dans le lieu existant au lieu d'une nouvelle fiche", () => {
    const osm: Array<ExistingItem & { description: string | null; opening_hours: string | null }> =
      [
        {
          id: "osm-1",
          provider: "openstreetmap",
          external_id: "way/42",
          kind: "activity",
          title: "Musée des Beaux-Arts",
          latitude: 45.76712,
          longitude: 4.83378,
          tags: { tourism: "museum", website: "https://www.mba-lyon.fr/" },
          description: null,
          opening_hours: "We-Mo 10:00-18:00",
        },
      ];
    const merge = mergeWithOsm(toCatalogRow(poi(2), "placeOfInterest", LYON, NOW), osm);
    expect(merge?.target.id).toBe("osm-1");
    expect(merge?.description).toBe("Un des plus grands musées d'Europe.");
    expect(merge?.openingHours).toBeNull();
    expect(merge?.tags).toMatchObject({
      tourism: "museum",
      website: "https://www.mba-lyon.fr/",
      datatourisme_uuid: "11111111-aaaa-4bbb-8ccc-000000000003",
      datatourisme_image_license: "CC BY-SA 4.0",
    });
    // Un lieu éloigné du même nom n'est pas fusionné.
    const far = [{ ...osm[0], latitude: 45.78, longitude: 4.86 }];
    expect(mergeWithOsm(toCatalogRow(poi(2), "placeOfInterest", LYON, NOW), far)).toBeNull();
  });
});

describe("requêtes", () => {
  it("clé dans l'en-tête, jamais dans l'URL ; lien « next » suivi sur l'hôte officiel seulement", async () => {
    const urls: string[] = [];
    const fetcher = vi.fn(async (url: string, init?: RequestInit) => {
      urls.push(url);
      expect(new Headers(init?.headers).get("X-API-Key")).toBe("cle-de-test-123");
      const page = urls.length;
      return new Response(
        JSON.stringify({
          objects: [],
          meta: {
            next:
              page === 1
                ? "https://api.datatourisme.fr/v1/placeOfInterest?api_key=cle-de-test-123&page=2"
                : "https://evil.example/next",
          },
        }),
      );
    });
    await fetchDatatourisme(fetcher, "placeOfInterest", LYON, {
      apiKey: "cle-de-test-123",
      userAgent: "UA",
      now: NOW,
      maxPages: 5,
    });
    expect(urls).toHaveLength(2);
    expect(urls.every((url) => !url.includes("cle-de-test"))).toBe(true);
    expect(catalogUrl("entertainmentAndEvent", LYON, NOW)).toContain(
      "takesPlaceAt.endDate%5Bgte%5D%3D2026-12-27",
    );
  });
});
