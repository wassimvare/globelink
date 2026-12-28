import { describe, expect, it } from "vitest";
import {
  buildCitySheet,
  citySheetHash,
  citySheetSlug,
  cleanSheetText,
  firstSentences,
  splitGuideBody,
  type CitySheetContent,
} from "./city-sheets.ts";
import { emptyInputs, lisbonInputs } from "./testing/city-sheet-fixtures.ts";

/** Tout le texte affiché d'une fiche (titres, paragraphes, puces, entrées, notes). */
function displayedText(content: CitySheetContent) {
  return content.sections
    .flatMap((section) => [
      section.title,
      section.note ?? "",
      ...section.blocks.flatMap((block) => [
        block.heading ?? "",
        ...block.paragraphs,
        ...block.bullets,
      ]),
      ...section.entries.flatMap((entry) => [entry.title, entry.text ?? "", entry.detail ?? ""]),
      ...section.links.flatMap((link) => [link.label, link.description ?? ""]),
    ])
    .join("\n");
}

describe("fiches villes : assemblage par règles", () => {
  it("assemble les rubriques présentes dans les sources, dans l'ordre", () => {
    const built = buildCitySheet(lisbonInputs(), "fr");
    expect(built.sectionKeys).toEqual([
      "overview",
      "when_to_go",
      "getting_around",
      "districts",
      "highlights",
      "eat",
      // Pas de « Dormir » : le seul hébergement est une fiche Wikivoyage anglaise.
      "budget",
      "safety",
      "practical",
    ]);
    expect(built.publishable).toBe(true);
    const overview = built.content.sections[0];
    expect(overview.blocks[0].paragraphs[0]).toBe(
      "Lisbonne est la capitale du Portugal, bâtie sur sept collines au bord du Tage. Ses tramways jaunes et ses miradouros font sa réputation. La ville est réputée pour le fado.",
    );
    const moving = built.content.sections.find((section) => section.key === "getting_around");
    expect(moving?.blocks.map((block) => block.heading)).toEqual(["Sur place", "Y aller"]);
    expect(moving?.blocks[0].bullets).toContain("Les funiculaires gravissent les collines.");
  });

  it("n'affiche pas une rubrique sans donnée", () => {
    const inputs = lisbonInputs();
    inputs.guides = inputs.guides.filter(
      (guide) => !["climate", "districts", "stay_safe"].includes(guide.section),
    );
    inputs.items = inputs.items.filter((item) => !item.price_text);
    inputs.facts = null;
    const built = buildCitySheet(inputs, "fr");
    expect(built.sectionKeys).not.toContain("when_to_go");
    expect(built.sectionKeys).not.toContain("districts");
    expect(built.sectionKeys).not.toContain("budget");
    expect(built.sectionKeys).not.toContain("practical");
    // La sécurité garde les liens officiels, sans extrait Wikivoyage.
    const safety = built.content.sections.find((section) => section.key === "safety");
    expect(safety?.blocks).toEqual([]);
    expect(safety?.links.map((link) => link.url)).toContain(
      "https://www.diplomatie.gouv.fr/fr/conseils-aux-voyageurs/conseils-par-pays-destination/",
    );
    expect(built.content.sources.map((source) => source.id)).not.toContain("wikidata");
  });

  it("donne les crédits de chaque source : auteur, licence, lien et date", () => {
    const { content } = buildCitySheet(lisbonInputs(), "fr");
    const byId = new Map(content.sources.map((source) => [source.id, source]));
    expect(byId.get("wikivoyage-fr")).toMatchObject({
      author: "Contributeurs Wikivoyage",
      license: "CC BY-SA 4.0",
      url: "https://fr.wikivoyage.org/wiki/Lisbonne",
      historyUrl: "https://fr.wikivoyage.org/wiki/Lisbonne?action=history",
      retrievedOn: "2026-12-20",
      revision: 123456,
    });
    expect(byId.get("openstreetmap")).toMatchObject({
      license: "ODbL 1.0",
      retrievedOn: "2026-12-19",
    });
    expect(byId.get("wikidata")).toMatchObject({ license: "CC0 1.0", retrievedOn: "2026-12-18" });
    expect(content.license.name).toBe("CC BY-SA 4.0");
    expect(content.dataUpdatedOn).toBe("2026-12-20");
    // Chaque bloc et chaque entrée renvoient à une source listée.
    for (const section of content.sections) {
      for (const block of section.blocks) expect(byId.has(block.sourceId)).toBe(true);
      for (const entry of section.entries) expect(byId.has(entry.sourceId)).toBe(true);
    }
  });

  it("n'invente aucun chiffre : chaque nombre affiché figure dans une source", () => {
    const inputs = lisbonInputs();
    const sourceDigits = JSON.stringify(inputs).replace(/[^\d]/g, " ");
    for (const lang of ["fr", "en"] as const) {
      const shown = displayedText(buildCitySheet(inputs, lang).content);
      const numbers = shown.match(/\d+/g) ?? [];
      expect(numbers.length).toBeGreaterThan(0);
      for (const number of numbers)
        expect(JSON.stringify(inputs).includes(number) || sourceDigits.includes(number)).toBe(true);
    }
  });

  it("recopie les prix tels qu'écrits par Wikivoyage, avec la date de la fiche", () => {
    const { content } = buildCitySheet(lisbonInputs(), "fr");
    const budget = content.sections.find((section) => section.key === "budget");
    expect(budget?.entries.map((entry) => [entry.title, entry.detail, entry.date])).toEqual([
      ["Pastéis de Belém", "1,40 € le pastel (indicatif, à vérifier)", "2026-05-02"],
      ["Oceanário", "Adulte 25 € (indicatif, à vérifier)", "2026-03-14"],
    ]);
    expect(budget?.note).toMatch(/indicatifs/);
    // Fournisseur sans licence connue : ni dans les incontournables ni dans le budget.
    expect(displayedText(content)).not.toContain("Visite non sourcée");
    expect(displayedText(content)).not.toContain("99 €");
  });

  it("met en avant les activités avec une photo libre et garde ses crédits", () => {
    const { content } = buildCitySheet(lisbonInputs(), "fr");
    const highlights = content.sections.find((section) => section.key === "highlights");
    const first = highlights?.entries[0];
    expect(first?.title).toBe("Tour de Belém");
    expect(first?.slug).toBe("tour-de-belem");
    expect(first?.item?.image_url).toMatch(/catalog-media\/openstreetmap\/belem\.jpg$/);
    expect(first?.item?.tags).toMatchObject({
      catalog_image_license: "CC BY-SA 4.0",
      catalog_image_attribution: "Jane Doe",
    });
    expect(first?.item?.tags).not.toHaveProperty("opening_hours_raw");
    const restaurant = content.sections
      .find((section) => section.key === "eat")
      ?.entries.find((entry) => entry.title === "Tasca do Chico");
    expect(restaurant?.detail).toBe("portuguese, fado");
  });

  it("garde une langue par fiche : la fiche anglaise n'utilise que les textes anglais", () => {
    const { content, sectionKeys } = buildCitySheet(lisbonInputs(), "en");
    expect(sectionKeys).toContain("overview");
    expect(sectionKeys).not.toContain("when_to_go");
    expect(sectionKeys).not.toContain("getting_around");
    const text = displayedText(content);
    expect(text).toContain("Lisbon is the capital of Portugal");
    expect(text).not.toContain("Oceanário");
    expect(text).toContain("Lisbon Destination Hostel");
    expect(content.sections.find((section) => section.key === "safety")?.links[0].url).toBe(
      "https://www.gov.uk/foreign-travel-advice",
    );
  });

  it("ne publie pas une zone sans contenu propre", () => {
    const built = buildCitySheet(emptyInputs(), "fr");
    expect(built.sectionKeys).toEqual(["highlights", "safety"]);
    expect(built.publishable).toBe(false);
  });

  it("produit la même empreinte pour les mêmes données, une autre sinon", async () => {
    const a = await citySheetHash(buildCitySheet(lisbonInputs(), "fr").content);
    const b = await citySheetHash(buildCitySheet(lisbonInputs(), "fr").content);
    const changed = lisbonInputs();
    changed.guides[0].body =
      "Lisbonne est une capitale lumineuse au bord du Tage, ouverte sur l'Atlantique.";
    const c = await citySheetHash(buildCitySheet(changed, "fr").content);
    expect(a).toMatch(/^[0-9a-f]{64}$/);
    expect(a).toBe(b);
    expect(c).not.toBe(a);
  });
});

describe("fiches villes : nettoyage et résumé", () => {
  it("retire le balisage wiki restant", () => {
    expect(cleanSheetText("Le [[Tage|fleuve]] et ''Alfama'' {{ref}} <b>ici</b>")).toBe(
      "Le fleuve et Alfama ici",
    );
  });

  it("garde des phrases entières", () => {
    expect(firstSentences("Première phrase. Deuxième phrase. Troisième.", 2, 200)).toBe(
      "Première phrase. Deuxième phrase.",
    );
    expect(firstSentences("Une phrase bien trop longue pour la limite fixée ici", 1, 30)).toBe(
      "Une phrase bien trop longue …",
    );
  });

  it("sépare paragraphes, puces et intertitres", () => {
    expect(splitGuideBody("Climat :\nUn texte assez long pour compter.\n• Une puce\n•")).toEqual({
      paragraphs: ["Un texte assez long pour compter."],
      bullets: ["Une puce"],
    });
  });

  it("donne un slug d'URL stable, avec le pays pour les homonymes", () => {
    expect(citySheetSlug("Séville")).toBe("seville");
    expect(citySheetSlug("Valence", "ES", true)).toBe("valence-es");
    expect(citySheetSlug("New York")).toBe("new-york");
  });

  it("aplatit les listes imbriquées et retire les intertitres de liste", () => {
    const parts = splitGuideBody(
      "Lyon est équipée de plusieurs gares principales.\n• En train :\n• • Lyon est reliée à Paris en 2 h.\n• • • • En voiture :\n• vers le nord : Paris, Bourgogne.",
    );
    expect(parts.bullets).toEqual([
      "Lyon est reliée à Paris en 2 h.",
      "vers le nord : Paris, Bourgogne.",
    ]);
  });
});
