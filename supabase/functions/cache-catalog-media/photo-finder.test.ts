import { describe, expect, it, vi } from "vitest";
import {
  createFetchJson,
  datatourismePhoto,
  fileMentionsPlace,
  findCatalogPhoto,
  isAllowedLicense,
  maxDistanceKm,
  mediaRejection,
  nameSimilarity,
  type PhotoCandidate,
  TemporaryFetchError,
  isRateLimit,
} from "./photo-finder.ts";

type Json = Record<string, unknown>;

/** Page imageinfo Commons simulée. */
function filePage(
  title: string,
  options: {
    license?: string;
    artist?: string;
    width?: number;
    height?: number;
    mime?: string;
    categories?: string;
    description?: string;
    nonFree?: string;
  } = {},
): Json {
  const name = title.replace(/^File:/, "");
  return {
    title: `File:${name}`,
    imageinfo: [
      {
        url: `https://upload.wikimedia.org/wikipedia/commons/a/ab/${encodeURIComponent(name)}`,
        thumburl: `https://upload.wikimedia.org/wikipedia/commons/thumb/a/ab/${encodeURIComponent(name)}/1600px-${encodeURIComponent(name)}`,
        thumbmime: options.mime ?? "image/jpeg",
        mime: options.mime ?? "image/jpeg",
        width: options.width ?? 4000,
        height: options.height ?? 3000,
        descriptionurl: `https://commons.wikimedia.org/wiki/File:${encodeURIComponent(name)}`,
        extmetadata: {
          LicenseShortName: { value: options.license ?? "CC BY-SA 4.0" },
          LicenseUrl: { value: "https://creativecommons.org/licenses/by-sa/4.0" },
          Artist: {
            value:
              options.artist ?? '<a href="//commons.wikimedia.org/wiki/User:Jane">Jane Doe</a>',
          },
          ImageDescription: { value: options.description ?? "" },
          Categories: { value: options.categories ?? "" },
          ...(options.nonFree ? { NonFree: { value: options.nonFree } } : {}),
        },
      },
    ],
  };
}

function pages(...list: Json[]) {
  return {
    query: { pages: Object.fromEntries(list.map((page, index) => [String(-1 - index), page])) },
  };
}

type Routes = {
  files?: Record<string, Json>;
  entities?: Record<string, Json>;
  wikidataNearby?: Array<{ title: string; dist: number }>;
  categories?: Record<string, Json[]>;
  commonsNearby?: Json[];
  wikipedia?: Record<string, string>;
};

function fakeFetch(routes: Routes) {
  const calls: string[] = [];
  const fetchJson = vi.fn(async (url: URL) => {
    const p = url.searchParams;
    calls.push(
      `${url.hostname}:${p.get("action")}:${p.get("list") ?? p.get("generator") ?? p.get("props") ?? ""}`,
    );
    if (url.hostname === "www.wikidata.org") {
      if (p.get("list") === "geosearch")
        return { query: { geosearch: routes.wikidataNearby ?? [] } };
      if (p.get("sites")) {
        const id = routes.wikipedia?.[`${p.get("sites")}:${p.get("titles")}`];
        return { entities: id ? { [id]: { id } } : { "-1": { missing: "" } } };
      }
      const ids = (p.get("ids") ?? "").split("|");
      return {
        entities: Object.fromEntries(
          ids.map((id) => [id, routes.entities?.[id] ?? { id, missing: "" }]),
        ),
      };
    }
    if (p.get("generator") === "categorymembers") {
      const category = (p.get("gcmtitle") ?? "").replace(/^Category:/, "");
      return pages(...(routes.categories?.[category] ?? []));
    }
    if (p.get("generator") === "geosearch") return pages(...(routes.commonsNearby ?? []));
    const title = (p.get("titles") ?? "").replace(/^File:/, "");
    return pages(routes.files?.[title] ?? { title: `File:${title}`, missing: "" });
  });
  return { fetchJson, calls };
}

function entity(
  id: string,
  label: string,
  claims: { p18?: string; p373?: string; p31?: string } = {},
): Json {
  const snak = (value: unknown) => [{ rank: "normal", mainsnak: { datavalue: { value } } }];
  return {
    id,
    labels: { fr: { language: "fr", value: label } },
    aliases: {},
    claims: {
      ...(claims.p18 ? { P18: snak(claims.p18) } : {}),
      ...(claims.p373 ? { P373: snak(claims.p373) } : {}),
      ...(claims.p31 ? { P31: snak({ id: claims.p31 }) } : {}),
    },
  };
}

function place(overrides: Partial<PhotoCandidate> = {}): PhotoCandidate {
  return {
    id: "00000000-0000-4000-8000-000000000001",
    provider: "openstreetmap",
    external_id: "way/1",
    kind: "activity",
    title: "Basilique Notre-Dame de Fourvière",
    category: "attraction",
    latitude: 45.7622,
    longitude: 4.8226,
    tags: { tourism: "attraction" },
    ...overrides,
  };
}

describe("licences et médias", () => {
  it("n'accepte que les licences réutilisables commercialement avec attribution", () => {
    for (const ok of [
      "CC BY-SA 4.0",
      "CC BY 2.0",
      "CC BY-SA 3.0 de",
      "CC0",
      "Public domain",
      "PD-old",
      "Licence Ouverte 2.0",
      "Etalab Open License 2.0",
    ])
      expect(isAllowedLicense(ok), ok).toBe(true);
    for (const ko of [
      "CC BY-NC 4.0",
      "CC BY-ND 2.0",
      "CC BY-NC-SA 3.0",
      "GFDL",
      "Fair use",
      "All rights reserved",
      "Attribution",
      "",
    ])
      expect(isAllowedLicense(ko), ko).toBe(false);
    expect(isAllowedLicense("CC BY-SA 4.0", "true")).toBe(false);
  });

  it("refuse logos, cartes, plans, blasons, portraits et petites images", () => {
    const base = {
      mime: "image/jpeg",
      width: 3000,
      height: 2000,
      description: "",
      objectName: "",
      categories: "",
    };
    expect(mediaRejection({ ...base, title: "Fourvière Lyon.jpg" })).toBeNull();
    expect(mediaRejection({ ...base, title: "Logo Musée.jpg" })).toBe("not-a-photo");
    expect(mediaRejection({ ...base, title: "Plan du château.jpg" })).toBe("not-a-photo");
    expect(mediaRejection({ ...base, title: "Blason de Lyon.png", mime: "image/png" })).toBe(
      "not-a-photo",
    );
    expect(mediaRejection({ ...base, title: "Locator map.jpg" })).toBe("not-a-photo");
    expect(
      mediaRejection({ ...base, title: "IMG_1.jpg", categories: "Portraits of men|1950s" }),
    ).toBe("not-a-photo");
    expect(
      mediaRejection({ ...base, title: "IMG_2.jpg", categories: "Politicians of France" }),
    ).toBe("person");
    expect(mediaRejection({ ...base, title: "Petit.jpg", width: 500 })).toBe("too-small");
    expect(mediaRejection({ ...base, title: "Dessin.svg", mime: "image/svg+xml" })).toBe("format");
  });
});

describe("correspondance des noms", () => {
  it("ne confond pas une église et une rue du même nom", () => {
    expect(
      nameSimilarity("Église Saint-Pierre", "Église Saint-Pierre de Lyon"),
    ).toBeGreaterThanOrEqual(0.8);
    expect(nameSimilarity("Église Saint-Pierre", "Rue Saint-Pierre")).toBeLessThan(0.8);
    expect(nameSimilarity("Louvre", "Musée du Louvre")).toBeGreaterThanOrEqual(0.8);
  });

  it("exige le nom du lieu dans le fichier", () => {
    expect(fileMentionsPlace("Parc de la Tête d'Or", "Lyon - Parc de la Tête d'Or - lac.jpg")).toBe(
      true,
    );
    expect(fileMentionsPlace("Église Saint-Pierre", "Saint-Pierre.jpg")).toBe(false);
    expect(fileMentionsPlace("Église Saint-Pierre", "Église Saint-Pierre, façade.jpg")).toBe(true);
    expect(fileMentionsPlace("Église Saint-Pierre", "Rue Saint-Pierre église.jpg")).toBe(true);
    expect(fileMentionsPlace("Musée", "Musée.jpg")).toBe(false);
  });

  it("adapte la distance à la catégorie", () => {
    expect(maxDistanceKm(place())).toBe(0.3);
    expect(maxDistanceKm(place({ tags: { leisure: "park" } }))).toBe(2);
    expect(maxDistanceKm(place({ kind: "restaurant", tags: { amenity: "restaurant" } }))).toBe(
      0.15,
    );
  });
});

describe("recherche d'une photo", () => {
  it("utilise P18 quand la fiche porte un identifiant Wikidata", async () => {
    const { fetchJson } = fakeFetch({
      entities: { Q1: entity("Q1", "Basilique Notre-Dame de Fourvière", { p18: "Fourviere.jpg" }) },
      files: { "Fourviere.jpg": filePage("Fourviere.jpg") },
    });
    const result = await findCatalogPhoto(place({ tags: { wikidata: "Q1" } }), fetchJson);
    expect(result.photo).toMatchObject({
      method: "wikidata-p18",
      wikidataId: "Q1",
      license: "CC BY-SA 4.0",
      attribution: "Jane Doe",
      licenseUrl: "https://creativecommons.org/licenses/by-sa/4.0",
      sourcePageUrl: "https://commons.wikimedia.org/wiki/File:Fourviere.jpg",
    });
  });

  it("retrouve l'élément Wikidata par nom et coordonnées, sans prendre un homonyme lointain ni une rue", async () => {
    const { fetchJson } = fakeFetch({
      wikidataNearby: [
        { title: "Q10", dist: 40 },
        { title: "Q11", dist: 120 },
      ],
      entities: {
        Q10: entity("Q10", "Rue de Fourvière"),
        Q11: entity("Q11", "Basilique Notre-Dame de Fourvière", { p18: "Basilique.jpg" }),
      },
      files: { "Basilique.jpg": filePage("Basilique.jpg") },
    });
    const result = await findCatalogPhoto(place(), fetchJson);
    expect(result.photo?.method).toBe("wikidata-p18");
    expect(result.wikidataId).toBe("Q11");
  });

  it("ignore un élément trop éloigné pour un monument", async () => {
    const { fetchJson } = fakeFetch({
      wikidataNearby: [{ title: "Q11", dist: 900 }],
      entities: {
        Q11: entity("Q11", "Basilique Notre-Dame de Fourvière", { p18: "Basilique.jpg" }),
      },
      files: { "Basilique.jpg": filePage("Basilique.jpg") },
    });
    const result = await findCatalogPhoto(place(), fetchJson);
    expect(result).toMatchObject({ photo: null, reason: "no-match", wikidataId: null });
  });

  it("prend la meilleure image libre de la catégorie Commons (P373)", async () => {
    const { fetchJson } = fakeFetch({
      entities: { Q2: entity("Q2", "Parc de la Tête d'Or", { p373: "Parc de la Tête d'Or" }) },
      categories: {
        "Parc de la Tête d'Or": [
          filePage("Logo parc.png", { mime: "image/png" }),
          filePage("Plan du parc.jpg"),
          filePage("Lac non libre.jpg", { license: "CC BY-NC 2.0" }),
          filePage("Petite vue.jpg", { width: 400, height: 300 }),
          filePage("Parc de la Tête d'Or - lac.jpg", { width: 3000, height: 2000 }),
          filePage("Allée.jpg", { width: 2000, height: 3000 }),
        ],
      },
    });
    const result = await findCatalogPhoto(
      place({ title: "Parc de la Tête d'Or", tags: { leisure: "park", wikidata: "Q2" } }),
      fetchJson,
    );
    expect(result.photo).toMatchObject({
      method: "wikidata-category",
      fileName: "Parc de la Tête d'Or - lac.jpg",
    });
  });

  it("refuse la photo non libre de l'élément et ne la remplace pas par une photo voisine au hasard", async () => {
    const { fetchJson } = fakeFetch({
      entities: { Q3: entity("Q3", "Musée des Confluences", { p18: "Confluences.jpg" }) },
      files: { "Confluences.jpg": filePage("Confluences.jpg", { license: "CC BY-NC-SA 4.0" }) },
      commonsNearby: [
        filePage("Quai Perrache coucher de soleil.jpg"),
        filePage("IMG_20190612.jpg", { description: "Vue du Rhône" }),
      ],
    });
    const result = await findCatalogPhoto(
      place({ title: "Musée des Confluences", tags: { tourism: "museum", wikidata: "Q3" } }),
      fetchJson,
    );
    expect(result).toMatchObject({
      photo: null,
      reason: "license-or-media-rejected",
      candidateFile: "Confluences.jpg",
    });
  });

  it("geosearch Commons : garde seulement un fichier qui nomme le lieu", async () => {
    const { fetchJson, calls } = fakeFetch({
      wikidataNearby: [],
      commonsNearby: [
        filePage("Place Bellecour Lyon.jpg"),
        filePage("Théâtre des Célestins - façade.jpg", {
          categories: "Théâtre des Célestins|Lyon",
        }),
      ],
    });
    const result = await findCatalogPhoto(
      place({ title: "Théâtre des Célestins", tags: { amenity: "theatre" } }),
      fetchJson,
    );
    expect(result.photo).toMatchObject({
      method: "commons-geosearch",
      fileName: "Théâtre des Célestins - façade.jpg",
    });
    expect(calls.some((call) => call.includes("geosearch"))).toBe(true);
  });

  it("pas de geosearch Commons pour un restaurant, ni sans nom distinctif", async () => {
    const restaurant = fakeFetch({ commonsNearby: [filePage("Chez Paul Lyon.jpg")] });
    expect(
      (
        await findCatalogPhoto(
          place({ kind: "restaurant", title: "Chez Paul", tags: {} }),
          restaurant.fetchJson,
        )
      ).photo,
    ).toBeNull();
    expect(
      restaurant.calls.some(
        (call) => call.startsWith("commons.wikimedia.org") && call.endsWith(":geosearch"),
      ),
    ).toBe(false);

    const generic = fakeFetch({ commonsNearby: [filePage("Musée.jpg")] });
    expect(
      (await findCatalogPhoto(place({ title: "Musée", tags: {} }), generic.fetchJson)).photo,
    ).toBeNull();
    expect(generic.calls).toEqual([]);
  });

  it("utilise directement le tag wikimedia_commons, et ignore les personnes (P31 = humain)", async () => {
    const direct = fakeFetch({ files: { "Pont.jpg": filePage("Pont.jpg") } });
    const result = await findCatalogPhoto(
      place({ tags: { wikimedia_commons: "File:Pont.jpg" } }),
      direct.fetchJson,
    );
    expect(result.photo?.method).toBe("commons-tag");

    const human = fakeFetch({
      entities: { Q5x: entity("Q5x", "Paul Bocuse", { p18: "Bocuse.jpg", p31: "Q5" }) },
      files: { "Bocuse.jpg": filePage("Bocuse.jpg") },
    });
    const none = await findCatalogPhoto(
      place({ title: "Paul Bocuse", tags: { wikidata: "Q5x" } }),
      human.fetchJson,
    );
    expect(none.photo).toBeNull();
  });

  it("exige un auteur pour CC BY, pas pour le domaine public", async () => {
    const { fetchJson } = fakeFetch({
      entities: {
        Q4: entity("Q4", "Basilique Notre-Dame de Fourvière", {
          p18: "Sans auteur.jpg",
          p373: "Fourvière",
        }),
      },
      files: { "Sans auteur.jpg": filePage("Sans auteur.jpg", { artist: "" }) },
      categories: {
        Fourvière: [filePage("Fourvière 1900.jpg", { license: "Public domain", artist: "" })],
      },
    });
    const result = await findCatalogPhoto(place({ tags: { wikidata: "Q4" } }), fetchJson);
    expect(result.photo).toMatchObject({
      fileName: "Fourvière 1900.jpg",
      license: "Public domain",
    });
    expect(result.photo?.attribution).toContain("domaine public");
  });
});

describe("requêtes polies", () => {
  it("envoie le User-Agent et distingue les erreurs temporaires", async () => {
    const fetchImpl = vi.fn(async () => new Response("{}", { status: 503 }));
    const fetchJson = createFetchJson(
      "GlobeLinkCatalogBot/test",
      fetchImpl as unknown as typeof fetch,
    );
    await expect(fetchJson(new URL("https://www.wikidata.org/w/api.php"))).rejects.toBeInstanceOf(
      TemporaryFetchError,
    );
    const init = (fetchImpl.mock.calls[0] as unknown as [URL, RequestInit])[1];
    expect((init.headers as Record<string, string>)["User-Agent"]).toBe("GlobeLinkCatalogBot/test");

    const lag = createFetchJson(
      "UA",
      (async () =>
        new Response(JSON.stringify({ error: { code: "maxlag" } }))) as unknown as typeof fetch,
    );
    await expect(lag(new URL("https://commons.wikimedia.org/w/api.php"))).rejects.toBeInstanceOf(
      TemporaryFetchError,
    );

    const blocked = createFetchJson("UA", fetchImpl as unknown as typeof fetch);
    await expect(blocked(new URL("https://example.org/api"))).rejects.toThrow(
      "blocked-upstream-host",
    );
  });
});

describe("photos DATAtourisme", () => {
  const tags = {
    datatourisme_image_url: "https://static.example-tourisme.fr/photos/visite.jpg",
    datatourisme_image_credit: "Office de tourisme / J. Martin",
    datatourisme_image_license: "Licence Ouverte 2.0",
    datatourisme_image_license_url: "https://www.etalab.gouv.fr/licence-ouverte-open-licence/",
    datatourisme_uri: "https://data.datatourisme.fr/13/abc",
  };

  it("garde crédit, licence et lien vers la fiche DATAtourisme", () => {
    expect(datatourismePhoto(tags)).toEqual({
      imageUrl: "https://static.example-tourisme.fr/photos/visite.jpg",
      sourcePageUrl: "https://data.datatourisme.fr/13/abc",
      license: "Licence Ouverte 2.0",
      licenseUrl: "https://www.etalab.gouv.fr/licence-ouverte-open-licence/",
      attribution: "Office de tourisme / J. Martin",
    });
  });

  it("refuse licence fermée, crédit manquant, absence de source ou image non HTTPS", () => {
    expect(datatourismePhoto({ ...tags, datatourisme_image_license: "CC BY-NC 4.0" })).toBeNull();
    expect(datatourismePhoto({ ...tags, datatourisme_image_credit: "" })).toBeNull();
    expect(datatourismePhoto({ ...tags, datatourisme_uri: "" })).toBeNull();
    expect(datatourismePhoto({ ...tags, datatourisme_uri: "https://evil.example/x" })).toBeNull();
    expect(
      datatourismePhoto({ ...tags, datatourisme_image_url: "http://static.example.fr/a.jpg" }),
    ).toBeNull();
  });
});

describe("limite de débit", () => {
  it("reconnaît les refus pour excès de requêtes", () => {
    for (const message of [
      "upstream-429",
      "image-429",
      "upstream-503",
      "image-503",
      "upstream-maxlag",
    ])
      expect(isRateLimit(message), message).toBe(true);
    for (const message of [
      "upstream-500",
      "image-502",
      "image-network",
      "network-TypeError",
      "image-404",
    ])
      expect(isRateLimit(message), message).toBe(false);
  });
});
