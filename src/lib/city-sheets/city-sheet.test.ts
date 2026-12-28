import { describe, expect, it } from "vitest";
import { buildCitySheet } from "../../../supabase/functions/sync-travel-catalog/city-sheets.ts";
import { lisbonInputs } from "../../../supabase/functions/sync-travel-catalog/testing/city-sheet-fixtures.ts";
import {
  citySheetSection,
  citySheetSlugFor,
  formatSheetDate,
  loadCitySheet,
  parseCitySheet,
} from "./city-sheet";
import {
  validateCitySheetSettings,
  validateCitySheetVisibility,
} from "@/lib/catalog/city-sheets.functions";

function row(content: unknown) {
  return {
    slug: "lisbonne",
    lang: "fr",
    city: "Lisbonne",
    country: "Portugal",
    content,
    generated_at: "2026-12-27T05:55:00Z",
    data_updated_on: "2026-12-20",
  };
}

describe("fiches villes côté application", () => {
  it("lit une fiche produite par le générateur", () => {
    const sheet = parseCitySheet(row(buildCitySheet(lisbonInputs(), "fr").content));
    expect(sheet?.city).toBe("Lisbonne");
    expect(sheet?.sections.map((section) => section.key)).toContain("overview");
    expect(citySheetSection(sheet, "budget")?.entries).toHaveLength(2);
    expect(sheet?.sources.find((source) => source.id === "wikivoyage-fr")?.license).toBe(
      "CC BY-SA 4.0",
    );
    expect(sheet?.dataUpdatedOn).toBe("2026-12-20");
  });

  it("n'affiche ni texte sans source connue ni lien non HTTPS", () => {
    const content = buildCitySheet(lisbonInputs(), "fr").content as any;
    content.sections[0].blocks[0].sourceId = "inconnue";
    content.sections
      .find((section: any) => section.key === "safety")
      .links.push({
        label: "Lien douteux",
        url: "javascript:alert(1)",
        description: null,
      });
    const sheet = parseCitySheet(row(content));
    const overview = citySheetSection(sheet, "overview");
    expect(overview?.blocks).toHaveLength(1);
    expect(citySheetSection(sheet, "safety")?.links.map((link) => link.label)).not.toContain(
      "Lien douteux",
    );
  });

  it("refuse une fiche invalide ou vide", () => {
    expect(parseCitySheet(null)).toBeNull();
    expect(parseCitySheet({ ...row({ sections: [] }) })).toBeNull();
    expect(
      parseCitySheet({ ...row(buildCitySheet(lisbonInputs(), "fr").content), slug: "../x" }),
    ).toBeNull();
  });

  it("lit la fiche par la RPC, sans erreur bloquante si elle manque", async () => {
    const content = buildCitySheet(lisbonInputs(), "fr").content;
    const ok = await loadCitySheet(
      { rpc: async () => ({ data: row(content), error: null }) },
      "Lisbonne",
    );
    expect(ok?.slug).toBe("lisbonne");
    const missing = await loadCitySheet(
      { rpc: async () => ({ data: null, error: { message: "function does not exist" } }) },
      "Lisbonne",
    );
    expect(missing).toBeNull();
  });

  it("formate slug et dates", () => {
    expect(citySheetSlugFor("Séville")).toBe("seville");
    expect(formatSheetDate("2026-03-14", "fr")).toBe("14 mars 2026");
    expect(formatSheetDate("2026-03-14", "en")).toBe("14 March 2026");
    expect(formatSheetDate(null)).toBeNull();
  });

  it("valide les réglages d'administration", () => {
    expect(validateCitySheetSettings({ enabled: true, perRunQuota: 10 })).toEqual({
      enabled: true,
      perRunQuota: 10,
    });
    expect(() => validateCitySheetSettings({ enabled: true, perRunQuota: 500 })).toThrow();
    expect(() => validateCitySheetVisibility({ areaId: "x", lang: "fr", hidden: true })).toThrow();
    expect(
      validateCitySheetVisibility({
        areaId: "1ba3bbc8-55af-4b41-8f63-c5c5a82d0b14",
        lang: "en",
        hidden: false,
      }),
    ).toMatchObject({ lang: "en", hidden: false });
  });
});
