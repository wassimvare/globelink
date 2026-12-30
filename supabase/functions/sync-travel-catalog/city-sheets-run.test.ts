import { describe, expect, it } from "vitest";
import {
  citySheetSlugs,
  isCitySheetStale,
  planCitySheets,
  runCitySheets,
  type CitySheetSourceRow,
} from "./city-sheets-run.ts";
import { CITY_SHEET_GENERATOR_VERSION } from "./city-sheets.ts";
import { lisbonInputs } from "./testing/city-sheet-fixtures.ts";

const NOW = new Date("2026-12-27T05:55:00Z");

function row(overrides: Partial<CitySheetSourceRow> = {}): CitySheetSourceRow {
  return {
    area_id: "area-lis",
    city: "Lisbonne",
    country: "Portugal",
    country_code: "PT",
    signature: "sig-1",
    sheets: null,
    ...overrides,
  };
}

/** Petite base simulée : RPC des sources et des données, table des fiches. */
class SheetDb {
  sheets: Array<Record<string, any>> = [];
  inputCalls = 0;
  constructor(
    public signature: string,
    public inputs = lisbonInputs(),
  ) {}
  async rpc(name: string) {
    if (name === "catalog_city_sheet_inputs") {
      this.inputCalls += 1;
      return { data: structuredClone(this.inputs), error: null };
    }
    const sheets: Record<string, unknown> = {};
    for (const sheet of this.sheets)
      sheets[sheet.lang] = {
        signature: sheet.source_signature,
        version: sheet.generator_version,
        hash: sheet.content_hash,
        generated_at: sheet.generated_at,
      };
    return {
      data: [row({ signature: this.signature, sheets: this.sheets.length ? sheets : null })],
      error: null,
    };
  }
  from(table: string) {
    expect(table).toBe("catalog_city_sheets");
    return {
      upsert: (value: Record<string, any>) => {
        const index = this.sheets.findIndex(
          (sheet) => sheet.area_id === value.area_id && sheet.lang === value.lang,
        );
        if (index >= 0) this.sheets[index] = structuredClone(value);
        else this.sheets.push(structuredClone(value));
        return Promise.resolve({ error: null });
      },
      update: (values: Record<string, any>) => {
        const filters: Record<string, unknown> = {};
        const apply = () => {
          for (const sheet of this.sheets)
            if (Object.entries(filters).every(([key, value]) => sheet[key] === value))
              Object.assign(sheet, values);
          return { error: null };
        };
        const chain = {
          eq(column: string, value: unknown) {
            filters[column] = value;
            return chain;
          },
          then(resolve: (value: { error: null }) => unknown) {
            return Promise.resolve(apply()).then(resolve);
          },
        };
        return chain;
      },
    };
  }
}

describe("fiches villes : régénération incrémentale", () => {
  it("repère une langue absente, une empreinte ou une version différente", () => {
    const fresh = {
      signature: "sig-1",
      version: CITY_SHEET_GENERATOR_VERSION,
      hash: "h",
      generated_at: "2026-12-26T05:55:00Z",
    };
    expect(isCitySheetStale(row({ sheets: { fr: fresh, en: fresh } }))).toBe(false);
    expect(isCitySheetStale(row({ sheets: { fr: fresh } }))).toBe(true);
    expect(isCitySheetStale(row({ signature: "sig-2", sheets: { fr: fresh, en: fresh } }))).toBe(
      true,
    );
    expect(isCitySheetStale(row({ sheets: { fr: fresh, en: { ...fresh, version: 0 } } }))).toBe(
      true,
    );
  });

  it("traite d'abord les zones jamais générées, dans la limite du quota", () => {
    const fresh = {
      signature: "s",
      version: CITY_SHEET_GENERATOR_VERSION,
      hash: "h",
      generated_at: "2026-12-20T00:00:00Z",
    };
    const rows = [
      row({
        area_id: "a",
        city: "Ancienne",
        signature: "changed",
        sheets: { fr: fresh, en: fresh },
      }),
      row({ area_id: "b", city: "Nouvelle" }),
      row({ area_id: "c", city: "À jour", signature: "s", sheets: { fr: fresh, en: fresh } }),
    ];
    expect(planCitySheets(rows, 10).map((entry) => entry.city)).toEqual(["Nouvelle", "Ancienne"]);
    expect(planCitySheets(rows, 1).map((entry) => entry.city)).toEqual(["Nouvelle"]);
    expect(planCitySheets(rows, 999)).toHaveLength(2);
  });

  it("départage deux villes homonymes par le code pays", () => {
    const slugs = citySheetSlugs([
      row({ area_id: "v-es", city: "Valence", country_code: "ES" }),
      row({ area_id: "v-fr", city: "Valence", country_code: "FR" }),
      row({ area_id: "lis", city: "Lisbonne" }),
    ]);
    expect([slugs.get("v-es"), slugs.get("v-fr"), slugs.get("lis")]).toEqual([
      "valence-es",
      "valence-fr",
      "lisbonne",
    ]);
  });

  it("ne régénère que si les données ont changé", async () => {
    const db = new SheetDb("sig-1");
    const first = await runCitySheets(db, { quota: 10, now: NOW });
    expect(first).toMatchObject({ areas: 1, stale: 1, generated: 2, unchanged: 0, errors: [] });
    expect(db.sheets.map((sheet) => [sheet.lang, sheet.slug, sheet.published])).toEqual([
      ["fr", "lisbonne", true],
      ["en", "lisbonne", true],
    ]);
    const generatedAt = db.sheets[0].generated_at;

    // Même empreinte : rien à faire, aucune lecture des données.
    const second = await runCitySheets(db, { quota: 10, now: new Date("2026-12-28T05:55:00Z") });
    expect(second).toMatchObject({ stale: 0, generated: 0, unchanged: 0 });
    expect(db.inputCalls).toBe(1);

    // Empreinte changée mais contenu identique : la fiche et sa date restent.
    db.signature = "sig-2";
    const third = await runCitySheets(db, { quota: 10, now: new Date("2026-12-29T05:55:00Z") });
    expect(third).toMatchObject({ generated: 0, unchanged: 2 });
    expect(db.sheets[0]).toMatchObject({ source_signature: "sig-2", generated_at: generatedAt });

    // Données réellement modifiées : nouvelle version de la fiche.
    db.signature = "sig-3";
    db.inputs.guides[0].body =
      "Lisbonne est une capitale lumineuse au bord du Tage, ouverte sur l'Atlantique.";
    const fourth = await runCitySheets(db, { quota: 10, now: new Date("2026-12-30T05:55:00Z") });
    expect(fourth).toMatchObject({ generated: 1, unchanged: 1 });
    expect(db.sheets.find((sheet) => sheet.lang === "fr")?.generated_at).toBe(
      "2026-12-30T05:55:00.000Z",
    );
  });

  it("journalise l'erreur d'une zone sans bloquer le passage", async () => {
    const db = new SheetDb("sig-1");
    db.rpc = async (name: string) =>
      name === "catalog_city_sheet_inputs"
        ? { data: null, error: { message: "délai dépassé" } as any }
        : { data: [row()], error: null };
    const result = await runCitySheets(db, { quota: 10, now: NOW });
    expect(result.errors).toEqual([{ area: "Lisbonne", message: "délai dépassé" }]);
    expect(result.generated).toBe(0);
  });
});
