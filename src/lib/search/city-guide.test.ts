import { describe, expect, it } from "vitest";
import { parseCityGuide } from "./city-guide";

const raw = {
  city: "Lisbonne",
  country: "Portugal",
  facts: {
    population: 545796,
    currency: "euro",
    currency_code: "EUR",
    languages: ["portugais"],
    timezones: ["UTC±00:00"],
    official_website: "https://www.lisboa.pt/",
    source_url: "https://www.wikidata.org/wiki/Q597",
    license: "CC0 1.0",
  },
  guides: [
    {
      lang: "en",
      section: "get_in",
      heading: "Get in",
      body: "The airport is 7 km north of the city centre, served by the metro.",
      source_url: "https://en.wikivoyage.org/wiki/Lisbon#Get_in",
    },
    {
      lang: "fr",
      section: "get_in",
      heading: "Aller",
      body: "L'aéroport est à 7 km au nord du centre, desservi par le métro.",
      source_url: "https://fr.wikivoyage.org/wiki/Lisbonne#Aller",
      history_url: "https://fr.wikivoyage.org/wiki/Lisbonne?action=history",
    },
    {
      lang: "en",
      section: "get_around",
      heading: "Get around",
      body: "Lisbon has a very efficient public transport network across the city.",
      source_url: "javascript:alert(1)",
    },
    { lang: "fr", section: "get_around", heading: "Circuler", body: "Trop court." },
  ],
};

describe("infos pratiques d'une ville", () => {
  it("garde une langue par section, celle de l'utilisateur d'abord", () => {
    const guide = parseCityGuide(raw, "fr")!;
    expect(guide.guides.map((g) => `${g.section}:${g.lang}`)).toEqual([
      "get_in:fr",
      "get_around:en",
    ]);
    expect(guide.guides[0]).toMatchObject({
      authors: "Contributeurs Wikivoyage",
      license: "CC BY-SA 4.0",
    });
    expect(guide.guides[1].sourceUrl).toBeNull();
    expect(guide.facts).toMatchObject({
      currencyCode: "EUR",
      population: 545796,
      license: "CC0 1.0",
    });
  });

  it("renvoie null sans ville connue", () => {
    expect(parseCityGuide(null)).toBeNull();
    expect(parseCityGuide({ city: "" })).toBeNull();
  });
});

describe("résumé Markdown des infos pratiques", () => {
  it("cite Wikidata et Wikivoyage avec leurs licences", async () => {
    const { cityGuideMarkdown } = await import("./city-guide");
    const markdown = cityGuideMarkdown(parseCityGuide(raw, "fr"));
    expect(markdown).toContain("monnaie EUR");
    expect(markdown).toContain("[Wikidata](https://www.wikidata.org/wiki/Q597), CC0 1.0");
    expect(markdown).toContain("CC BY-SA 4.0");
    expect(markdown).toContain(
      "[Contributeurs Wikivoyage](https://fr.wikivoyage.org/wiki/Lisbonne?action=history)",
    );
    expect(cityGuideMarkdown(null)).toBe("");
  });

  it("ignore les rubriques réservées aux fiches villes", () => {
    const guide = parseCityGuide({
      city: "Lisbonne",
      facts: null,
      guides: [
        { lang: "fr", section: "intro", heading: "Lisbonne", body: "Présentation ".repeat(10) },
        { lang: "fr", section: "get_around", heading: "Circuler", body: "Le tram 28 ".repeat(10) },
      ],
    });
    expect(guide?.guides.map((entry) => entry.section)).toEqual(["get_around"]);
  });
});
