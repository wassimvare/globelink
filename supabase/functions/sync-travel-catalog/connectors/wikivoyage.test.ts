import { describe, expect, it } from "vitest";
import {
  extractListings,
  renderWikitext,
  splitSections,
  splitTemplateParams,
  wikivoyageRows,
} from "./wikivoyage.ts";

const area = {
  id: "area-1",
  city: "Lisbonne",
  country: "Portugal",
  country_code: "PT",
  iata_code: "LIS",
  latitude: 38.7223,
  longitude: -9.1393,
  radius_m: 8000,
};

const wikitext = `Intro.
== Aller ==
L'[[aéroport Humberto Delgado]] est à {{km|7}} du centre.
== Circuler ==
Le '''métro''' fonctionne de 6 h 30 à 1 h, avec quatre lignes.<ref>source</ref>
== Voir ==
* {{voir | nom=Tour de Belém | alt=Torre de Belém | url=https://www.torrebelem.gov.pt | adresse=Av. Brasília | lat=38.6916 | long=-9.2160 | horaire=Tlj 10 h-17 h 30 | prix=8 € | wikidata=Q208503 | image=Torre Belem.jpg | description=Tour [[manuélin|manuéline]] du {{s|XVI}}.}}
* {{voir | nom=Tour de Belém | lat=38.6917 | long=-9.2161 }}
== Manger ==
* {{manger | nom=Café A Brasileira | lat=38.7107 | long=-9.1424 | prix={{Prix|3|€}} }}
== Se loger ==
* {{se loger | nom=Pensão Lisboa }}
`;

const page = {
  pageId: 123,
  title: "Lisbonne",
  url: "https://fr.wikivoyage.org/wiki/Lisbonne",
  revisionId: 456,
  timestamp: "2026-11-30T10:00:00Z",
  wikitext,
};

describe("connecteur Wikivoyage", () => {
  it("découpe les paramètres sans casser les modèles imbriqués", () => {
    expect(splitTemplateParams("voir | nom=A | description={{s|XVI}} [[a|b]]")).toEqual([
      "voir ",
      " nom=A ",
      " description={{s|XVI}} [[a|b]]",
    ]);
  });

  it("rend le wikicode en texte brut", () => {
    expect(
      renderWikitext(
        "L'[[aéroport X|aéroport]] '''ouvert'''.<ref>x</ref> [[Fichier:a.jpg|vignette]]",
      ),
    ).toBe("L'aéroport ouvert.");
  });

  it("reconnaît les sections françaises", () => {
    const sections = splitSections(wikitext, "fr");
    expect([...sections.keys()].sort()).toEqual(
      ["do", "eat", "get_around", "get_in", "see", "sleep"].filter((key) => key !== "do").sort(),
    );
  });

  it("extrait les fiches avec leurs champs", () => {
    const listings = extractListings(splitSections(wikitext, "fr").get("see")!.body, "see");
    expect(listings[0]).toMatchObject({
      name: "Tour de Belém",
      alt: "Torre de Belém",
      latitude: 38.6916,
      longitude: -9.216,
      wikidata: "Q208503",
    });
    expect(listings[0].description).toContain("manuéline");
  });

  it("normalise vers le catalogue avec attribution CC BY-SA et prix indicatif", () => {
    const { rows, guides } = wikivoyageRows(page, "fr", area, new Date("2026-12-01T00:00:00Z"));
    expect(rows).toHaveLength(4);
    const tower = rows[0];
    expect(tower).toMatchObject({
      provider: "wikivoyage",
      external_id: "fr:123:tour-de-belem",
      kind: "activity",
      source_url: "https://fr.wikivoyage.org/wiki/Lisbonne#Voir",
      price_text: "8 € (indicatif, à vérifier)",
    });
    expect(tower.tags).toMatchObject({
      license: "CC BY-SA 4.0",
      wikivoyage_section: "see",
      wikivoyage_history_url: "https://fr.wikivoyage.org/wiki/Lisbonne?action=history",
    });
    expect(rows[1].external_id).toBe("fr:123:tour-de-belem-2");
    expect(rows.find((row) => row.kind === "restaurant")?.title).toBe("Café A Brasileira");
    expect(rows.find((row) => row.kind === "hotel")?.latitude).toBeNull();
    expect(guides.map((guide) => guide.section)).toEqual(["get_in", "get_around"]);
    expect(guides[1].text).not.toContain("source");
  });
});
