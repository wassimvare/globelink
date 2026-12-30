import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { buildCitySheet } from "../../../supabase/functions/sync-travel-catalog/city-sheets.ts";
import { lisbonInputs } from "../../../supabase/functions/sync-travel-catalog/testing/city-sheet-fixtures.ts";
import { parseCitySheet, type CitySheet } from "@/lib/city-sheets/city-sheet";

// Rendu sans routeur ni requêtes réseau : liens et photos simplifiés.
vi.mock("@tanstack/react-router", () => ({
  Link: ({
    children,
    to,
    params,
    search,
    className,
  }: {
    children: ReactNode;
    to: string;
    params?: Record<string, string>;
    search?: Record<string, string>;
    className?: string;
  }) => {
    let href = to;
    for (const [key, value] of Object.entries(params ?? {})) href = href.replace(`$${key}`, value);
    const query = new URLSearchParams(search ?? {}).toString();
    return createElement("a", { href: query ? `${href}?${query}` : href, className }, children);
  },
}));
vi.mock("@/components/CatalogImage", () => ({
  CatalogImage: ({ item }: { item: { title: string } }) =>
    createElement("img", { alt: item.title, "data-testid": "photo" }),
}));

const { CitySheetView, citySheetReportSearch } = await import("./CitySheetView");

function sheet(): CitySheet {
  return parseCitySheet({
    slug: "lisbonne",
    lang: "fr",
    city: "Lisbonne",
    country: "Portugal",
    content: buildCitySheet(lisbonInputs(), "fr").content,
    generated_at: "2026-12-26T05:55:00Z",
    data_updated_on: "2026-12-20",
  }) as CitySheet;
}

describe("page Fiche ville", () => {
  const html = renderToStaticMarkup(createElement(CitySheetView, { sheet: sheet() }));

  it("dit que c'est une Fiche GlobeLink préparée sans IA, avec sa date", () => {
    expect(html).toContain("Fiche GlobeLink");
    expect(html).toContain("sans IA");
    expect(html).toContain("Mise à jour : 20 décembre 2026");
  });

  it("affiche les rubriques présentes seulement", () => {
    expect(html).toContain('id="rubrique-overview"');
    expect(html).toContain('id="rubrique-budget"');
    expect(html).not.toContain('id="rubrique-sleep"');
  });

  it("montre les crédits : auteurs, licences, page d'origine et historique", () => {
    expect(html).toContain("Sources et crédits");
    expect(html).toContain("CC BY-SA 4.0");
    expect(html).toContain("https://fr.wikivoyage.org/wiki/Lisbonne");
    expect(html).toContain("historique des auteurs");
    expect(html).toContain("ODbL");
    expect(html).toContain("CC0");
  });

  it("affiche la photo libre déjà stockée, jamais une image sans licence", () => {
    expect(html).toContain('alt="Tour de Belém"');
    expect(html).not.toContain('alt="Mosteiro dos Jerónimos"');
  });

  it("propose « Signaler une erreur » vers le support existant", () => {
    expect(html).toContain("Signaler une erreur");
    expect(html).toContain("/settings/help?sujet=");
    expect(citySheetReportSearch(sheet())).toEqual({
      sujet: "Erreur dans la Fiche GlobeLink Lisbonne (fr)",
      categorie: "feedback",
    });
  });

  it("ouvre les liens externes dans un nouvel onglet sans transmettre la page", () => {
    expect(html).toMatch(
      /href="https:\/\/www\.diplomatie\.gouv\.fr[^"]*" target="_blank" rel="noopener noreferrer nofollow"/,
    );
  });
});
