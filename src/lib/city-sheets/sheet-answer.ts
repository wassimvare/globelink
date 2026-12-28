// Réponse à une question courante à partir de la Fiche GlobeLink de la ville :
// on recopie les rubriques utiles, avec leurs sources. Aucun texte n'est
// inventé : les seules phrases ajoutées sont des modèles fixes qui disent d'où
// vient l'information ou qu'elle manque.

import type { QuestionIntent } from "@/lib/search/question-intent";
import {
  CITY_SHEET_LABEL,
  formatSheetDate,
  type CitySheet,
  type CitySheetSection,
  type CitySheetSectionKey,
} from "./city-sheet";

/** Rubriques de la fiche utiles pour chaque intention, dans l'ordre d'affichage. */
export const INTENT_SECTIONS: Record<QuestionIntent, CitySheetSectionKey[]> = {
  trip_days: ["getting_around"],
  things_to_do: ["highlights", "districts"],
  when_to_go: ["when_to_go"],
  cost: ["budget"],
  sleep: ["sleep", "districts"],
  eat: ["eat"],
  getting_around: ["getting_around"],
  kids: ["highlights"],
  safety: ["safety"],
  practical: ["practical"],
  overview: ["overview", "highlights"],
};

/** Phrase honnête quand la fiche n'a pas la rubrique demandée. */
const MISSING: Record<QuestionIntent, string> = {
  trip_days: "",
  things_to_do: "La fiche ne liste pas encore d'incontournables pour cette ville.",
  when_to_go:
    "Aucune source de la fiche ne parle de la meilleure période pour partir : je n'ai pas de réponse précise.",
  cost: "Aucune source de la fiche n'indique de prix ou de budget : je n'ai pas de réponse précise sur le coût sur place.",
  sleep: "La fiche ne contient pas encore d'adresses ou de conseils pour dormir.",
  eat: "La fiche ne contient pas encore d'adresses ou de conseils pour manger.",
  getting_around: "La fiche ne contient pas encore d'informations sur les déplacements.",
  kids: "La fiche ne liste pas encore d'incontournables pour cette ville.",
  safety: "",
  practical: "La fiche ne contient pas encore d'infos pratiques (monnaie, langue, fuseau horaire).",
  overview: "",
};

const KIDS_NOTE =
  "Les sources de la fiche ne disent pas quels lieux conviennent aux enfants : voici les incontournables de la ville. Les résultats de recherche ci-dessous écartent bars et boîtes de nuit ; vérifie l'âge minimum et l'accès poussette auprès de chaque lieu.";

/** Neutralise le balisage Markdown venu des sources. */
export function mdText(value: string) {
  return value
    .replace(/[\\`*_#[\]<>|]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function mdUrl(url: string) {
  return url.replace(/[()\s]/g, encodeURIComponent);
}

export function sectionsForIntents(intents: QuestionIntent[]) {
  const keys: CitySheetSectionKey[] = [];
  for (const intent of intents)
    for (const key of INTENT_SECTIONS[intent]) if (!keys.includes(key)) keys.push(key);
  return keys;
}

function renderSection(section: CitySheetSection, maxEntries: number) {
  const lines = [`### ${mdText(section.title)}`];
  for (const block of section.blocks) {
    if (block.heading) lines.push(`**${mdText(block.heading)}**`);
    for (const paragraph of block.paragraphs) lines.push(mdText(paragraph));
    for (const bullet of block.bullets) lines.push(`- ${mdText(bullet)}`);
  }
  for (const entry of section.entries.slice(0, maxEntries)) {
    const parts = [`**${mdText(entry.title)}**`];
    if (entry.text) parts.push(mdText(entry.text));
    if (entry.detail) parts.push(mdText(entry.detail));
    if (entry.date) parts.push(`relevé du ${formatSheetDate(entry.date) ?? entry.date}`);
    lines.push(`- ${parts.join(" — ")}`);
  }
  for (const link of section.links)
    lines.push(
      `- [${mdText(link.label)}](${mdUrl(link.url)})${link.description ? ` — ${mdText(link.description)}` : ""}`,
    );
  if (section.note) lines.push(`_${mdText(section.note)}_`);
  return lines.join("\n");
}

export function usedSourceIds(sections: CitySheetSection[]) {
  const ids = new Set<string>();
  for (const section of sections) {
    for (const block of section.blocks) ids.add(block.sourceId);
    for (const entry of section.entries) ids.add(entry.sourceId);
  }
  return ids;
}

export function sheetCredits(sheet: CitySheet, sections: CitySheetSection[]) {
  const ids = usedSourceIds(sections);
  const sources = sheet.sources.filter((source) => ids.has(source.id));
  if (!sources.length) return "";
  const lines = sources.map((source) => {
    const author = source.author ? `${mdText(source.author)}, ` : "";
    const link = source.url ? ` — [page d'origine](${mdUrl(source.url)})` : "";
    const date = source.retrievedOn ? `, relevé du ${formatSheetDate(source.retrievedOn)}` : "";
    return `- ${mdText(source.label)} : ${author}${mdText(source.license)}${date}${link}`;
  });
  const shareAlike = sources.some((source) => /BY-SA/i.test(source.license))
    ? `\nTexte repris de Wikivoyage et adapté : cette fiche est diffusée sous ${mdText(sheet.license.name)} ([licence](${mdUrl(sheet.license.url)})).`
    : "";
  return `**Sources et crédits**\n${lines.join("\n")}${shareAlike}`;
}

export type SheetAnswer = {
  text: string;
  sectionKeys: CitySheetSectionKey[];
  missing: QuestionIntent[];
};

/** Texte Markdown de la réponse : rubriques utiles de la fiche, puis crédits. */
export function composeSheetAnswer(
  sheet: CitySheet,
  intents: QuestionIntent[],
  options: { sheetPath?: string } = {},
): SheetAnswer {
  const sections: CitySheetSection[] = [];
  const missing: QuestionIntent[] = [];
  const notes: string[] = [];
  for (const intent of intents) {
    const found = INTENT_SECTIONS[intent]
      .map((key) => sheet.sections.find((section) => section.key === key))
      .filter((section): section is CitySheetSection => Boolean(section));
    if (intent === "kids") notes.push(KIDS_NOTE);
    // La première rubrique est la réponse attendue : si elle manque, on le dit.
    const primary = INTENT_SECTIONS[intent][0];
    if (!found.some((section) => section.key === primary) && MISSING[intent]) {
      missing.push(intent);
      notes.push(MISSING[intent]);
    }
    for (const section of found) if (!sections.includes(section)) sections.push(section);
  }
  const updated = formatSheetDate(sheet.dataUpdatedOn ?? sheet.generatedAt);
  const header = `**${CITY_SHEET_LABEL} · ${mdText(sheet.city)}** — préparée automatiquement à partir de sources ouvertes, sans IA${updated ? ` (données du ${updated})` : ""}.`;
  const parts = [header, ...notes, ...sections.map((section) => renderSection(section, 6))];
  const credits = sheetCredits(sheet, sections);
  if (credits) parts.push(credits);
  if (options.sheetPath) parts.push(`[Voir la fiche complète](${mdUrl(options.sheetPath)})`);
  return { text: parts.join("\n\n"), sectionKeys: sections.map((section) => section.key), missing };
}

/** Garde seulement les rubriques et sources utiles, pour l'envoyer au navigateur. */
export function trimSheet(sheet: CitySheet, keys: CitySheetSectionKey[]): CitySheet {
  const sections = keys
    .map((key) => sheet.sections.find((section) => section.key === key))
    .filter((section): section is CitySheetSection => Boolean(section));
  const ids = usedSourceIds(sections);
  return { ...sheet, sections, sources: sheet.sources.filter((source) => ids.has(source.id)) };
}

/**
 * Sécurité et visas sans fiche (ville inconnue, pays seul) : uniquement les
 * liens officiels, comme la fiche « Avant de partir ».
 */
export const OFFICIAL_SAFETY_ANSWER = [
  "**Sécurité et formalités** — la source fiable est le site officiel de ton pays de départ, mis à jour en continu :",
  "- [Conseils aux voyageurs — France Diplomatie](https://www.diplomatie.gouv.fr/fr/conseils-aux-voyageurs/conseils-par-pays-destination/) — sécurité, formalités d'entrée (visa, passeport) et santé, pays par pays.",
  "- [Ariane — inscription des voyageurs](https://pastel.diplomatie.gouv.fr/fildariane/) — service officiel d'inscription des Français pendant un voyage.",
  "- [Voyages internationaux et santé — OMS](https://www.who.int/health-topics/travel-and-health) — recommandations sanitaires générales.",
  "_GlobeLink ne donne pas d'avis sur les visas : les règles dépendent de ta nationalité et changent ; vérifie toujours sur le site officiel avant de partir._",
].join("\n");
