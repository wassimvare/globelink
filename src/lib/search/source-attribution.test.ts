import { describe, expect, it } from "vitest";
import { attributionLine, catalogItemAttribution } from "./source-attribution";

describe("catalogItemAttribution", () => {
  it("attribue OpenStreetMap sous ODbL", () => {
    const attribution = catalogItemAttribution({
      provider: "openstreetmap",
      source_url: "https://www.openstreetmap.org/node/1",
    });
    expect(attribution.license).toBe("ODbL 1.0");
    expect(attribution.licenseUrl).toBe("https://www.openstreetmap.org/copyright");
    expect(attributionLine(attribution)).toBe(
      "OpenStreetMap · Contributeurs OpenStreetMap · ODbL 1.0",
    );
  });

  it("attribue Wikivoyage sous CC BY-SA et Wikidata sous CC0", () => {
    expect(
      catalogItemAttribution({ provider: "wikivoyage", tags: { wikivoyage_lang: "en" } }),
    ).toMatchObject({ sourceLabel: "Wikivoyage (en)", license: "CC BY-SA 4.0" });
    expect(catalogItemAttribution({ provider: "wikidata" }).license).toBe("CC0 1.0");
  });

  it("garde la licence propre à chaque image Wikimedia", () => {
    const attribution = catalogItemAttribution({
      provider: "openstreetmap",
      tags: {
        catalog_image_source_url: "https://commons.wikimedia.org/wiki/File:A.jpg",
        catalog_image_license: "CC BY-SA 3.0",
        catalog_image_attribution: "Jane Doe",
      },
    });
    expect(attribution.image).toEqual({
      source: "Wikimedia Commons",
      license: "CC BY-SA 3.0",
      licenseUrl: null,
      author: "Jane Doe",
      sourceUrl: "https://commons.wikimedia.org/wiki/File:A.jpg",
    });
  });

  it("attribue les fiches DATAtourisme et signale un lieu OSM complété par DATAtourisme", () => {
    const own = catalogItemAttribution({
      provider: "datatourisme",
      source_url: "https://data.datatourisme.fr/13/abc",
      tags: {
        datatourisme_publisher: "ONLYLYON Tourisme",
        catalog_image_source: "datatourisme",
        catalog_image_source_url: "https://data.datatourisme.fr/13/abc",
        catalog_image_license: "Licence Ouverte 2.0",
        catalog_image_attribution: "J. Martin",
      },
    });
    expect(own).toMatchObject({
      sourceLabel: "DATAtourisme",
      author: "ONLYLYON Tourisme",
      license: "Licence Ouverte 2.0",
      licenseUrl: "https://www.etalab.gouv.fr/licence-ouverte-open-licence/",
    });
    expect(own.image).toMatchObject({ source: "DATAtourisme", author: "J. Martin" });

    const merged = catalogItemAttribution({
      provider: "openstreetmap",
      tags: { datatourisme_uri: "https://data.datatourisme.fr/13/def" },
    });
    expect(merged.sourceLabel).toBe("OpenStreetMap");
    expect(merged.enrichedBy).toMatchObject({
      label: "DATAtourisme",
      url: "https://data.datatourisme.fr/13/def",
      license: "Licence Ouverte 2.0",
    });
  });

  it("n'invente pas de licence pour une source inconnue et refuse les liens non https", () => {
    const attribution = catalogItemAttribution({
      provider: "autre",
      source_url: "http://exemple.org/x",
    });
    expect(attribution.sourceUrl).toBeNull();
    expect(attribution.license).toContain("à vérifier");
  });

  it("relie les auteurs Wikivoyage à l'historique de la page", () => {
    const attribution = catalogItemAttribution({
      provider: "wikivoyage",
      source_url: "https://fr.wikivoyage.org/wiki/Lisbonne#Voir",
      tags: { wikivoyage_lang: "fr", wikivoyage_history_url: "https://fr.wikivoyage.org/wiki/Lisbonne?action=history" },
    });
    expect(attribution.authorUrl).toBe("https://fr.wikivoyage.org/wiki/Lisbonne?action=history");
    expect(attribution.needsVerification).toBe(false);
  });

  it("marque les fiches RSS « à vérifier » avec la licence du flux", () => {
    const attribution = catalogItemAttribution({
      provider: "tourism-rss",
      source_url: "https://tourisme.example.org/e/1",
      tags: { feed_title: "Office de tourisme", feed_license: "Licence Ouverte 2.0", verification_status: "a_verifier" },
    });
    expect(attribution).toMatchObject({ license: "Licence Ouverte 2.0", needsVerification: true });
  });
});
