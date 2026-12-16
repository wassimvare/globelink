import { describe, expect, it } from "vitest";
import { parseTravelQuery } from "./query-parser";

describe("parseTravelQuery", () => {
  it("comprend « resto pas cher à Lisbonne »", () => {
    const parsed = parseTravelQuery("resto pas cher à Lisbonne");
    expect(parsed.city).toBe("Lisbonne");
    expect(parsed.country).toBe("Portugal");
    expect(parsed.latitude).toBeCloseTo(38.72, 1);
    expect(parsed.kinds).toEqual(["restaurant"]);
    expect(parsed.budget).toBe("low");
    expect(parsed.budgetMax).toBe(1);
    expect(parsed.keywords).toBe("");
  });

  it("reconnaît les noms anglais et les thèmes", () => {
    const parsed = parseTravelQuery("Museums in Lisbon wheelchair accessible");
    expect(parsed.city).toBe("Lisbonne");
    expect(parsed.themes).toEqual(["culture"]);
    expect(parsed.kinds).toEqual(["activity"]);
    expect(parsed.wheelchair).toBe(true);
  });

  it("garde les mots-clés utiles et détecte les contraintes", () => {
    const parsed = parseTravelQuery("pizzeria ouverte maintenant à Rome avec des enfants");
    expect(parsed.city).toBe("Rome");
    expect(parsed.kinds).toEqual(["restaurant"]);
    expect(parsed.openNow).toBe(true);
    expect(parsed.children).toBe(true);
    expect(parsed.keywords).toBe("");
    const sushi = parseTravelQuery("meilleurs sushis à Paris");
    expect(sushi.keywords).toBe("sushis");
  });

  it("convertit un prix en niveau de budget selon la catégorie", () => {
    expect(parseTravelQuery("hôtel moins de 70 € à Lyon").budget).toBe("low");
    expect(parseTravelQuery("restaurant moins de 40 euros à Lyon").budget).toBe("medium");
    expect(parseTravelQuery("hôtel de luxe à Tokyo").budget).toBe("high");
    expect(parseTravelQuery("hôtel de luxe à Tokyo").budgetMax).toBeNull();
  });

  it("déduit un restaurant d'un type de cuisine en gardant le mot-clé", () => {
    const parsed = parseTravelQuery("sushi à Lisbonne");
    expect(parsed.kinds).toEqual(["restaurant"]);
    expect(parsed.keywords).toBe("sushi");
    expect(parseTravelQuery("musée à Lisbonne").kinds).toEqual(["activity"]);
  });

  it("capture une ville hors dictionnaire et évite les faux positifs", () => {
    const porto = parseTravelQuery("que faire à Coimbra");
    expect(porto.city).toBe("Coimbra");
    expect(porto.latitude).toBeNull();
    expect(porto.kinds).toEqual(["activity"]);
    expect(parseTravelQuery("nice restaurant in Paris").city).toBe("Paris");
    expect(parseTravelQuery("plage à Nice").city).toBe("Nice");
    expect(parseTravelQuery("restaurant ouvert le dimanche").openNow).toBe(false);
  });
});
