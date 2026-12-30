// Questions courantes → Fiches GlobeLink : liste de questions réelles (bien
// reconnues, mal formulées, ville inconnue, intention inconnue).
import { describe, expect, it } from "vitest";
import { buildCitySheet } from "../../../supabase/functions/sync-travel-catalog/city-sheets.ts";
import { lisbonInputs } from "../../../supabase/functions/sync-travel-catalog/testing/city-sheet-fixtures.ts";
import type { SearchCatalogRow, SearchRpcClient } from "@/lib/search/catalog-search";
import {
  answerGlobeLinkSearch,
  forQuestion,
  NO_PRECISE_ANSWER,
} from "@/lib/search/globelink-search.server";
import { parseTravelQuery, suggestCity } from "@/lib/search/query-parser";
import {
  detectQuestionIntent,
  leadingPlaceName,
  stripIntentWords,
} from "@/lib/search/question-intent";
import { composeSheetAnswer, sectionsForIntents } from "./sheet-answer";
import { parseCitySheet, type CitySheet } from "./city-sheet";

const NOW = new Date("2026-12-26T09:00:00Z");

const QUESTIONS: Array<[string, string[], number | null]> = [
  ["que faire à Lisbonne ?", ["things_to_do"], null],
  ["Quoi faire a lisbonne", ["things_to_do"], null],
  ["que fair a Lisbonne", ["things_to_do"], null],
  ["les incontournables de Lisbonne", ["things_to_do"], null],
  ["Lisbonne en 3 jours", ["trip_days"], 3],
  ["3 jours à Lisbonne avec enfants", ["trip_days", "kids"], 3],
  ["un week-end à Lyon", ["trip_days"], 2],
  ["Lisbonne 4 nuits", ["trip_days"], 5],
  ["Lisbonne en deux jours", ["trip_days"], 2],
  ["quand partir à Lisbonne ?", ["when_to_go"], null],
  ["meilleure période pour visiter Lisbonne", ["when_to_go"], null],
  ["c'est cher Lisbonne ?", ["cost"], null],
  ["Lisbonne c'est cher ?", ["cost"], null],
  ["quel budget pour Lisbonne", ["cost"], null],
  ["où dormir à Lisbonne", ["sleep"], null],
  ["ou loger a Lisbonne ?", ["sleep"], null],
  ["où manger à Lisbonne", ["eat"], null],
  ["spécialités à Lisbonne", ["eat"], null],
  ["comment se déplacer à Lisbonne ?", ["getting_around"], null],
  ["transports en commun Lisbonne", ["getting_around"], null],
  ["Lisbonne avec enfants", ["kids"], null],
  ["Lisbonne en famille", ["kids"], null],
  ["sécurité Lisbonne", ["safety"], null],
  ["faut-il un visa pour Tokyo ?", ["safety"], null],
  ["things to do in Lisbon", ["things_to_do"], null],
  ["Lisbon in 2 days", ["trip_days"], 2],
  ["is Lisbon expensive?", ["cost"], null],
  ["where to stay in Lisbon", ["sleep"], null],
  ["is Lisbon safe?", ["safety"], null],
  ["best time to visit Lisbon", ["when_to_go"], null],
  ["Lisbon with kids", ["kids"], null],
  ["monnaie Tokyo", ["practical"], null],
  // Pas de question courante : recherche classique.
  ["resto pas cher à Lisbonne", [], null],
  ["musées à Lyon", [], null],
  ["pourquoi la tour de Belém est blanche ?", [], null],
];

describe("questions courantes : intentions reconnues par règles", () => {
  it.each(QUESTIONS)("« %s »", (question, intents, days) => {
    const detected = detectQuestionIntent(question);
    expect(detected.intents).toEqual(intents);
    expect(detected.days).toBe(days);
  });

  it("repère les questions et la langue", () => {
    expect(detectQuestionIntent("pourquoi la tour de Belém est blanche ?").question).toBe(true);
    expect(detectQuestionIntent("musées à Lyon").question).toBe(false);
    expect(detectQuestionIntent("is Lisbon expensive?").lang).toBe("en");
    expect(detectQuestionIntent("c'est cher Lisbonne ?").lang).toBe("fr");
  });

  it("retire les mots de la formulation des mots-clés", () => {
    expect(stripIntentWords("quand partir")).toBe("");
    expect(stripIntentWords("faut-il visa")).toBe("");
    expect(stripIntentWords("sushis")).toBe("sushis");
  });

  it("corrige prudemment une ville mal orthographiée", () => {
    expect(suggestCity("lisbone")?.city).toBe("Lisbonne");
    expect(suggestCity("toulouze")?.city).toBe("Toulouse");
    expect(suggestCity("barcelonne")?.city).toBe("Barcelone");
    expect(suggestCity("parks")).toBeNull();
    expect(suggestCity("musee")).toBeNull();
    expect(suggestCity("lisbonne")).toBeNull();
    const fixed = forQuestion(parseTravelQuery("quoi faire a lisbone"));
    expect(fixed.city).toBe("Lisbonne");
    expect(fixed.keywords).toBe("");
    expect(fixed.understood[0]).toContain("orthographe corrigée");
  });

  it("reconnaît une ville hors dictionnaire en tête de phrase", () => {
    expect(forQuestion(parseTravelQuery("Avignon en 3 jours")).city).toBe("Avignon");
    expect(forQuestion(parseTravelQuery("Coimbra c'est cher ?")).city).toBe("Coimbra");
    expect(leadingPlaceName("Visa pour le Japon")).toBeNull();
    expect(leadingPlaceName("Quand partir ?")).toBeNull();
    expect(leadingPlaceName("que faire")).toBeNull();
  });
});

function sheetRow() {
  return {
    slug: "lisbonne",
    lang: "fr",
    city: "Lisbonne",
    country: "Portugal",
    content: buildCitySheet(lisbonInputs(), "fr").content,
    generated_at: "2026-12-26T05:55:00Z",
    data_updated_on: "2026-12-20",
  };
}

let counter = 0;
function row(overrides: Partial<SearchCatalogRow>): SearchCatalogRow {
  counter += 1;
  return {
    id: `row-${counter}`,
    provider: "openstreetmap",
    external_id: `node/${counter}`,
    kind: "activity",
    slug: `lieu-${counter}`,
    title: `Lieu ${counter}`,
    description: "Fiche de test",
    category: "Musée",
    city: "Lisbonne",
    country: "Portugal",
    latitude: 38.71 + counter * 0.001,
    longitude: -9.14,
    image_url: null,
    source_url: `https://www.openstreetmap.org/node/${counter}`,
    booking_url: null,
    price_text: null,
    opening_hours: "Mo-Su 09:00-19:00",
    tags: { tourism: "museum" },
    fetched_at: "2026-12-01T00:00:00Z",
    distance_km: 1,
    budget_level: null,
    quality: 0.6,
    text_rank: 0.5,
    score: 0.6,
    ...overrides,
  };
}

/** Faux PostgreSQL : catalogue de Lisbonne et fiche publiée de Lisbonne seulement. */
function fakeClient(options: { sheets?: boolean; planQuota?: "ok" | "limit" | "missing" } = {}) {
  const calls: Array<{ fn: string; args: Record<string, unknown> }> = [];
  const activities = Array.from({ length: 8 }, (_, index) =>
    row({ title: `Musée ${index + 1}`, kind: "activity" }),
  );
  const restaurants = Array.from({ length: 4 }, (_, index) =>
    row({
      title: `Tasca ${index + 1}`,
      kind: "restaurant",
      category: "Restaurant",
      tags: { amenity: "restaurant" },
      opening_hours: "Mo-Su 12:00-23:00",
    }),
  );
  const client = {
    rpc: async (fn: string, args: Record<string, unknown>) => {
      calls.push({ fn, args });
      if (fn === "reserve_free_ai_usage") {
        if (options.planQuota === "limit")
          return { data: null, error: { message: "AI_DAILY_LIMIT" } };
        if (options.planQuota === "missing")
          return {
            data: null,
            error: { message: "function reserve_free_ai_usage does not exist" },
          };
        return { data: 2, error: null };
      }
      if (fn === "get_city_sheet") {
        if (options.sheets === false)
          return { data: null, error: { message: "function get_city_sheet does not exist" } };
        const city = String(args.p_city).toLowerCase();
        return { data: city === "lisbonne" ? sheetRow() : null, error: null };
      }
      if (fn === "get_area_guide") return { data: null, error: null };
      if (args.p_city !== "Lisbonne") return { data: [], error: null };
      const kinds = (args.p_kinds as string[] | null) ?? [];
      if (kinds.includes("restaurant") && !kinds.includes("activity"))
        return { data: restaurants, error: null };
      if (kinds.includes("hotel") && !kinds.includes("activity")) return { data: [], error: null };
      return { data: activities, error: null };
    },
  };
  return { client: client as unknown as SearchRpcClient, calls };
}

async function ask(
  question: string,
  options: { sheets?: boolean; planQuota?: "ok" | "limit" | "missing" } = {},
) {
  const { client, calls } = fakeClient(options);
  const result = await answerGlobeLinkSearch(client, question, {
    now: NOW,
    withCitySheet: true,
    withCityGuide: false,
  });
  return { result, calls };
}

describe("questions courantes : réponses tirées des fiches", () => {
  it("« que faire à Lisbonne ? » : incontournables de la fiche, sources et lien", async () => {
    const { result } = await ask("que faire à Lisbonne ?");
    expect(result.intents).toEqual(["things_to_do"]);
    expect(result.sheetSections).toContain("highlights");
    expect(result.answer).toContain("Fiche GlobeLink · Lisbonne");
    expect(result.answer).toContain("sans IA");
    expect(result.answer).toContain("Tour de Belém");
    expect(result.answer).toContain("Sources et crédits");
    expect(result.answer).toContain("OpenStreetMap");
    expect(result.answer).toContain("[Voir la fiche complète](/villes/lisbonne)");
    expect(result.noPreciseAnswer).toBe(false);
    // La fiche envoyée au navigateur ne garde que les rubriques utilisées.
    expect(result.citySheet?.sections.map((section) => section.key)).toEqual(result.sheetSections);
  });

  it("« c'est cher Lisbonne ? » : seulement les prix écrits dans Wikivoyage, datés", async () => {
    const { result } = await ask("c'est cher Lisbonne ?");
    expect(result.sheetSections).toEqual(["budget"]);
    expect(result.answer).toContain("25 €");
    expect(result.answer).toContain("relevé du");
    expect(result.answer).not.toContain("99 €");
    expect(result.answer).not.toContain("estimation");
    expect(result.answer).toContain("CC BY-SA 4.0");
  });

  it("« quand partir à Lisbonne ? » reprend la rubrique climat", async () => {
    const { result } = await ask("quand partir à Lisbonne ?");
    expect(result.sheetSections).toEqual(["when_to_go"]);
    expect(result.answer.toLowerCase()).toContain("climat");
  });

  it("« où dormir » sans adresse dans la fiche : le dit honnêtement", async () => {
    const { result } = await ask("où dormir à Lisbonne ?");
    // La fiche française n'a pas de rubrique « Dormir » (l'auberge n'est décrite qu'en anglais).
    expect(result.sheetSections).not.toContain("sleep");
    expect(result.answer).toContain("ne contient pas encore d'adresses ou de conseils pour dormir");
  });

  it("« comment se déplacer » et « sécurité / visa »", async () => {
    const around = await ask("comment se déplacer à Lisbonne ?");
    expect(around.result.sheetSections).toEqual(["getting_around"]);
    const safety = await ask("faut-il un visa pour Lisbonne ?");
    expect(safety.result.sheetSections).toEqual(["safety"]);
    expect(safety.result.answer).toContain("France Diplomatie");
  });

  it("« Lisbonne avec enfants » : incontournables et avertissement honnête", async () => {
    const { result, calls } = await ask("Lisbonne avec enfants");
    expect(result.sheetSections).toContain("highlights");
    expect(result.answer).toContain("ne disent pas quels lieux conviennent aux enfants");
    const search = calls.find((call) => call.fn === "search_catalog");
    expect(search?.args.p_query ?? null).toBeNull();
  });

  it("« Lisbonne en 3 jours » : programme du planificateur à règles, sans prix estimé", async () => {
    const { result } = await ask("Lisbonne en 3 jours");
    expect(result.intents).toEqual(["trip_days"]);
    expect(result.answer).toContain("Programme indicatif sur 3 jours");
    expect(result.answer).toContain("Jour 1");
    expect(result.answer).toContain("Jour 3");
    expect(result.answer).toContain("Musée");
    expect(result.answer).not.toMatch(/estimation|€/);
    expect(result.answer).toContain("planificateur GlobeLink+");
    // Puis la rubrique « Se déplacer » de la fiche.
    expect(result.sheetSections).toEqual(["getting_around"]);
    expect(result.answer.indexOf("Programme indicatif")).toBeLessThan(
      result.answer.indexOf("Fiche GlobeLink"),
    );
  });

  it("programme gratuit : compté dans le quota du jour (search_plan)", async () => {
    const { calls } = await ask("Lisbonne en 3 jours");
    const reserve = calls.find((call) => call.fn === "reserve_free_ai_usage");
    expect(reserve?.args).toMatchObject({ p_feature: "search_plan", p_mode: "plan" });
  });

  it("programme gratuit limité à 3 jours", async () => {
    const { result } = await ask("Lisbonne en 6 jours");
    expect(result.answer).toContain("Programme indicatif sur 3 jours");
    expect(result.answer).not.toContain("Jour 4");
    expect(result.answer).toContain("Seuls les 3 premiers jours");
  });

  it("quota du jour atteint : pas de programme, la fiche reste disponible", async () => {
    const { result } = await ask("Lisbonne en 3 jours", { planQuota: "limit" });
    expect(result.answer).toContain("tes 3 programmes gratuits d'aujourd'hui");
    expect(result.answer).not.toContain("Programme indicatif");
    expect(result.sheetSections).toEqual(["getting_around"]);
  });

  it("compteur pas encore installé : le programme reste servi", async () => {
    const { result } = await ask("Lisbonne en 3 jours", { planQuota: "missing" });
    expect(result.answer).toContain("Programme indicatif sur 3 jours");
  });

  it("mal formulée : « quoi faire a lisbone » trouve quand même Lisbonne", async () => {
    const { result } = await ask("quoi faire a lisbone");
    expect(result.city).toBe("Lisbonne");
    expect(result.sheetSections).toContain("highlights");
  });

  it("ville sans fiche : pas de réponse précise, résultats de recherche", async () => {
    const { result } = await ask("que faire à Coimbra ?");
    expect(result.noPreciseAnswer).toBe(true);
    expect(result.citySheet).toBeNull();
    expect(result.answer).toContain("Je n'ai pas encore de Fiche GlobeLink pour Coimbra");
    expect(result.answer).toContain("pas de réponse précise");
  });

  it("question sans ville : demande la ville ; visa sans ville : liens officiels seulement", async () => {
    const vague = await ask("que faire ?");
    expect(vague.result.answer).toContain("précise la ville");
    const visa = await ask("visa pour le Japon");
    expect(visa.result.answer).toContain("précise la ville");
    expect(visa.result.answer).toContain("diplomatie.gouv.fr");
    expect(visa.result.answer).toContain("ne donne pas d'avis sur les visas");
  });

  it("intention inconnue : « je n'ai pas de réponse précise » + résultats", async () => {
    const { result } = await ask("pourquoi la tour de Belém est blanche ?");
    expect(result.intents).toEqual([]);
    expect(result.noPreciseAnswer).toBe(true);
    expect(result.answer.startsWith(NO_PRECISE_ANSWER)).toBe(true);
  });

  it("recherche classique inchangée, et nom de ville seul = présentation", async () => {
    const search = await ask("resto pas cher à Lisbonne");
    expect(search.result.intents).toEqual([]);
    expect(search.result.citySheet).toBeNull();
    expect(search.result.noPreciseAnswer).toBe(false);
    const city = await ask("Lisbonne");
    expect(city.result.intents).toEqual(["overview"]);
    expect(city.result.sheetSections).toContain("overview");
    const unknownCity = await ask("Coimbra");
    expect(unknownCity.result.noPreciseAnswer).toBe(false);
  });

  it("sans la migration : la recherche répond sans fiche ni erreur", async () => {
    const { result } = await ask("que faire à Lisbonne ?", { sheets: false });
    expect(result.citySheet).toBeNull();
    expect(result.results.length).toBeGreaterThan(0);
  });

  it("désactivé par défaut (GlobeLink+ inchangé)", async () => {
    const { client, calls } = fakeClient();
    const result = await answerGlobeLinkSearch(client, "que faire à Lisbonne ?", { now: NOW });
    expect(result.intents).toEqual([]);
    expect(calls.some((call) => call.fn === "get_city_sheet")).toBe(false);
  });
});

describe("composition des réponses", () => {
  const sheet = parseCitySheet(sheetRow()) as CitySheet;

  it("n'affiche que les crédits des rubriques montrées", () => {
    const answer = composeSheetAnswer(sheet, ["practical"]);
    expect(answer.sectionKeys).toEqual(["practical"]);
    expect(answer.text).toContain("Wikidata");
    expect(answer.text).not.toContain("Wikivoyage (fr)");
  });

  it("associe chaque intention à ses rubriques", () => {
    expect(sectionsForIntents(["things_to_do", "eat"])).toEqual(["highlights", "districts", "eat"]);
  });

  it("neutralise le balisage venu des sources", () => {
    const tricky = structuredClone(sheet);
    tricky.sections[0].blocks[0].paragraphs = ["Texte [lien](javascript:alert(1)) **gras**"];
    const answer = composeSheetAnswer(tricky, ["overview"]);
    expect(answer.text).not.toContain("](javascript");
    expect(answer.text).not.toContain("**gras**");
  });
});
