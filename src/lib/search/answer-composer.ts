// Texte court construit à partir de modèles de phrases : aucune génération,
// aucun fait inventé. Tout ce qui est dit vient des fiches trouvées.

import type { CatalogSearchHit, CatalogSearchOutcome } from "./catalog-search";
import type { ParsedTravelQuery } from "./query-parser";

export const SEARCH_CAUTION =
  "Horaires, prix et disponibilités sont indicatifs et peuvent avoir changé : vérifie-les auprès de la source avant de te déplacer ou de réserver.";

const KIND_PLURAL: Record<string, string> = {
  restaurant: "restaurants et cafés",
  hotel: "hébergements",
  activity: "lieux à visiter",
  deal: "offres",
};
const THEME_LABEL: Record<string, string> = {
  culture: "culture",
  nature: "nature",
  loisirs: "loisirs",
};
const BUDGET_SYMBOL: Record<number, string> = { 1: "€", 2: "€€", 3: "€€€" };

function hash(value: string) {
  let result = 0;
  for (let index = 0; index < value.length; index += 1)
    result = (result * 31 + value.charCodeAt(index)) >>> 0;
  return result;
}

function pick<T>(options: T[], seed: string) {
  return options[hash(seed) % options.length];
}

export function describeTarget(parsed: ParsedTravelQuery) {
  const kinds = parsed.kinds.filter((kind) => !(parsed.themes.length && kind === "activity"));
  const subject = kinds.length
    ? kinds.map((kind) => KIND_PLURAL[kind] ?? kind).join(" et ")
    : parsed.themes.length
      ? `lieux ${parsed.themes.map((theme) => THEME_LABEL[theme]).join(" et ")}`
      : "lieux";
  const themed =
    kinds.length && parsed.themes.length
      ? `${subject} (${parsed.themes.map((theme) => THEME_LABEL[theme]).join(", ")})`
      : subject;
  return parsed.city ? `${themed} à ${parsed.city}` : themed;
}

function constraintsSentence(parsed: ParsedTravelQuery) {
  const parts: string[] = [];
  if (parsed.budget === "low")
    parts.push("petit budget (fiches indiquées comme bon marché ou sans prix connu)");
  if (parsed.budget === "medium") parts.push("budget moyen au maximum");
  if (parsed.budget === "high") parts.push("adresses haut de gamme connues en premier");
  if (parsed.wheelchair) parts.push("accès en fauteuil roulant renseigné « oui »");
  if (parsed.openNow) parts.push("ouvert maintenant d'après l'horaire publié");
  if (parsed.children) parts.push("sans bars ni boîtes de nuit");
  return parts.length ? `Filtres appliqués : ${parts.join(", ")}.` : "";
}

export function formatDistance(km: number | null) {
  if (km === null) return null;
  if (km < 1) return `à ${Math.max(50, Math.round((km * 1000) / 50) * 50)} m du centre`;
  return `à ${km.toFixed(1).replace(".", ",")} km du centre`;
}

const CATEGORY_LABELS: Record<string, string> = {
  musee: "Musée",
  activite: "Activité",
  restaurant: "Restaurant",
  hotel: "Hôtel",
  event: "Événement",
  culture: "Culture",
  nature: "Nature",
};

/** Libellé lisible d'une catégorie du catalogue (« musee » → « Musée »). */
export function categoryLabel(category: string | null | undefined) {
  const value = String(category ?? "").trim();
  if (!value) return null;
  const known = CATEGORY_LABELS[value.toLowerCase()];
  if (known) return known;
  const spaced = value.replace(/_/g, " ");
  return spaced.charAt(0).toUpperCase() + spaced.slice(1);
}

export function hitHighlights(hit: CatalogSearchHit) {
  const facts: string[] = [];
  const category = categoryLabel(hit.item.category);
  if (category) facts.push(category);
  const distance = formatDistance(hit.distanceKm);
  if (distance) facts.push(distance);
  if (hit.budgetLevel) facts.push(`budget indicatif ${BUDGET_SYMBOL[hit.budgetLevel]}`);
  if (hit.openNow === true) facts.push("ouvert maintenant selon l'horaire publié");
  if (hit.openNow === false) facts.push("fermé maintenant selon l'horaire publié");
  if (hit.item.tags?.wheelchair === "yes" || hit.item.tags?.wheelchair === "designated")
    facts.push("accès fauteuil renseigné");
  return facts;
}

export function composeSearchAnswer(parsed: ParsedTravelQuery, outcome: CatalogSearchOutcome) {
  const target = describeTarget(parsed);
  const seed = parsed.raw;
  const lines: string[] = [];
  const count = outcome.hits.length;

  if (!count) {
    lines.push(
      pick(
        [
          `Je n'ai trouvé aucune fiche de ${target} correspondant à ta recherche dans le catalogue GlobeLink.`,
          `Le catalogue GlobeLink ne contient pas encore de fiche de ${target} qui corresponde à ta recherche.`,
        ],
        seed,
      ),
    );
    if (outcome.unknownHoursSkipped)
      lines.push(
        `${outcome.unknownHoursSkipped} fiche(s) ont été écartées car leurs horaires ne sont pas connus : retire « ouvert maintenant » pour les voir.`,
      );
    lines.push(
      parsed.city
        ? "Essaie une formulation plus large (par exemple sans budget ni catégorie), ou explore la carte : le catalogue s'enrichit chaque nuit à partir de sources ouvertes."
        : "Précise une ville (par exemple « musées à Lyon ») pour que la recherche cible le bon endroit.",
    );
  } else {
    lines.push(
      pick(
        [
          `Voici ${count} ${count > 1 ? "fiches" : "fiche"} de ${target} trouvées dans le catalogue GlobeLink.`,
          `J'ai sélectionné ${count} ${count > 1 ? "fiches" : "fiche"} de ${target} dans le catalogue GlobeLink.`,
          `${count} ${count > 1 ? "résultats" : "résultat"} pour ${target}, classés par pertinence, proximité et qualité de la fiche.`,
        ],
        seed,
      ),
    );
    if (outcome.relaxedKeywords)
      lines.push(
        "Aucune fiche ne contenait exactement tes mots-clés : les résultats ci-dessous ne gardent que la ville et la catégorie.",
      );
    const first = outcome.hits[0];
    const facts = hitHighlights(first);
    lines.push(
      `En tête : **${first.item.title}**${facts.length ? ` (${facts.join(", ")})` : ""}, source ${first.attribution.sourceLabel}.`,
    );
    const others = outcome.hits.slice(1, 3).map((hit) => `**${hit.item.title}**`);
    if (others.length) lines.push(`À regarder aussi : ${others.join(" et ")}.`);
  }

  const constraints = constraintsSentence(parsed);
  if (constraints) lines.push(constraints);
  lines.push(SEARCH_CAUTION);
  return lines.join("\n\n");
}

/** Phrase ajoutée quand la demande relève du planificateur GlobeLink+. */
export const PLANNER_HINT =
  "Pour un programme jour par jour appliqué à ton carnet, utilise le planificateur GlobeLink+.";
