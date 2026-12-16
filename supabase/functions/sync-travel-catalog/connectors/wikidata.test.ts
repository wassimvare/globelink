import { describe, expect, it } from "vitest";
import {
  cityFactsQuery,
  monumentMatchesItem,
  monumentTags,
  parseCityFacts,
  parseMonumentFacts,
} from "./wikidata.ts";

const uri = (value: string) => ({ type: "uri", value });
const lit = (value: string) => ({ type: "literal", value });

describe("connecteur Wikidata", () => {
  it("cherche les villes autour du centre de la zone", () => {
    const query = cityFactsQuery({ latitude: 38.72, longitude: -9.14 });
    expect(query).toContain("Point(-9.1400 38.7200)");
    expect(query).toContain("wdt:P1082");
  });

  it("garde la ville la plus peuplée et agrège ses fiches", () => {
    const facts = parseCityFacts([
      {
        city: uri("http://www.wikidata.org/entity/Q597"),
        cityLabel: lit("Lisbonne"),
        population: lit("545796"),
        currencyLabel: lit("euro"),
        currencyCode: lit("EUR"),
        langLabel: lit("portugais"),
        countryTzLabel: lit("UTC±00:00"),
        website: uri("https://www.lisboa.pt/"),
        frwv: uri("https://fr.wikivoyage.org/wiki/Lisbonne"),
        enwv: uri("https://en.wikivoyage.org/wiki/Lisbon"),
      },
      {
        city: uri("http://www.wikidata.org/entity/Q1"),
        cityLabel: lit("Petit bourg"),
        population: lit("900"),
      },
    ]);
    expect(facts).toMatchObject({
      wikidataId: "Q597",
      population: 545796,
      currencyCode: "EUR",
      languages: ["portugais"],
      timezones: ["UTC±00:00"],
      officialWebsite: "https://www.lisboa.pt/",
      wikivoyage: { fr: "Lisbonne", en: "Lisbon" },
    });
  });

  it("enrichit un monument seulement s'il est à moins de 1 km", () => {
    const facts = parseMonumentFacts([
      {
        item: uri("http://www.wikidata.org/entity/Q208503"),
        coord: lit("Point(-9.216 38.6916)"),
        website: uri("https://www.torrebelem.gov.pt/"),
        heritageLabel: lit("patrimoine mondial"),
        inception: lit("1519-01-01T00:00:00Z"),
        image: uri("http://commons.wikimedia.org/wiki/Special:FilePath/Torre_Bel%C3%A9m.jpg"),
      },
      {
        item: uri("http://www.wikidata.org/entity/Q208503"),
        heritageLabel: lit("sans protection particulière"),
      },
    ]).get("Q208503")!;
    expect(facts.heritage).toEqual(["patrimoine mondial"]);
    expect(facts.commonsImage).toBe("File:Torre Belém.jpg");
    expect(monumentMatchesItem(facts, { latitude: 38.692, longitude: -9.2165 })).toBe(true);
    expect(monumentMatchesItem(facts, { latitude: 38.72, longitude: -9.14 })).toBe(false);
    const tags = monumentTags(
      facts,
      { website: "https://osm.example/", wikimedia_commons: null },
      new Date("2026-12-01"),
    );
    expect(tags).toMatchObject({
      website: "https://osm.example/",
      wikidata_website: "https://www.torrebelem.gov.pt/",
      inception_year: 1519,
      wikimedia_commons: "File:Torre Belém.jpg",
      wikidata_license: "CC0 1.0",
    });
  });
});
