// Questions courantes reconnues par règles (fr, en), sans IA : « que faire à
// Lisbonne », « Lisbonne en 3 jours », « quand partir à Lisbonne », « c'est
// cher Lisbonne ? », « où dormir / manger », « comment se déplacer »,
// « avec enfants », « sécurité / visa ». Chaque intention renvoie aux
// rubriques de la Fiche GlobeLink de la ville.

import { normalizeQueryText } from "./query-parser";

export type QuestionIntent =
  | "trip_days"
  | "things_to_do"
  | "when_to_go"
  | "cost"
  | "sleep"
  | "eat"
  | "getting_around"
  | "kids"
  | "safety"
  | "practical"
  | "overview";

export type DetectedQuestion = {
  intents: QuestionIntent[];
  /** Nombre de jours demandé (« en 3 jours », « un week-end » = 2). */
  days: number | null;
  /** Vrai si le texte ressemble à une question (point d'interrogation, mot interrogatif). */
  question: boolean;
  /** Langue des formulations reconnues, pour choisir la fiche. */
  lang: "fr" | "en";
};

type IntentRule = { intent: QuestionIntent; fr: RegExp; en: RegExp };

const NUMBER_WORDS: Record<string, number> = {
  un: 1,
  une: 1,
  one: 1,
  deux: 2,
  two: 2,
  trois: 3,
  three: 3,
  quatre: 4,
  four: 4,
  cinq: 5,
  five: 5,
  six: 6,
  sept: 7,
  seven: 7,
  huit: 8,
  eight: 8,
  neuf: 9,
  nine: 9,
  dix: 10,
  ten: 10,
};
const NUMBER = `(\\d{1,2}|${Object.keys(NUMBER_WORDS).join("|")})`;
const DAYS_PATTERN = new RegExp(
  `(?:^|\\s)${NUMBER}\\s*(jours?|journees?|j|days?|nuits?|nights?)(?=\\s|$)`,
);
const WEEKEND_PATTERN = /\b(week[ -]?ends?|un we|long weekend)\b/;
const WEEK_PATTERN = /\b(une|1|a|one) (semaine|week)\b/;

// L'ordre fixe la priorité d'affichage quand plusieurs intentions sont présentes.
const RULES: IntentRule[] = [
  {
    intent: "things_to_do",
    fr: /\b((que|quoi|koi) (faire|fair|fere|faires)|qu est ce qu (on|il y a a) (peut )?faire|que voir|quoi voir|que visiter|quoi visiter|a voir|a visiter|a faire|incontournables?|immanquables?|lieux? (a voir|phares)|sites? (a voir|phares))\b/,
    en: /\b(things to do|what to do|what to see|must see|top sights|sightseeing|attractions)\b/,
  },
  {
    intent: "when_to_go",
    fr: /\b(quand (partir|aller|visiter|voyager|y aller)|meilleurs? (periode|saison|moment|mois)|meilleure (periode|saison)|quelle saison|quelle periode|climat)\b/,
    en: /\b(best time|when to (go|visit|travel)|best (season|month)|climate)\b/,
  },
  {
    intent: "cost",
    fr: /\b(c est (tres |trop |vraiment |pas |plutot )?(cher|chere|couteux|couteuse|abordable)|est ce (que c est )?(cher|couteux)|(est|reste) (elle |il )?(cher|chere|couteux|couteuse)|cout de la vie|niveau des prix|combien (ca |cela )?coute|combien faut il|quel budget|budget (pour|a|de|journalier|par jour)|prevoir comme budget|prix sur place)\b/,
    en: /\b(expensive|cost of living|how much (does it|is it|money)|budget for|daily budget|prices in)\b/,
  },
  {
    intent: "sleep",
    fr: /\b(ou (dormir|loger|sejourner|se loger|passer la nuit)|se loger|quel quartier pour (dormir|loger)|ou trouver un (hotel|logement|hebergement))\b/,
    en: /\b(where to (stay|sleep)|accommodation|place to stay)\b/,
  },
  {
    intent: "eat",
    fr: /\b(ou (manger|dejeuner|diner|bruncher)|que manger|quoi manger|specialites?( locales?| culinaires?)?|plats? typiques?|cuisine locale|gastronomie locale)\b/,
    en: /\b(where to eat|what to eat|local (food|dishes|cuisine))\b/,
  },
  {
    intent: "getting_around",
    fr: /\b(se deplacer|circuler|deplacements?|transports?( en commun| publics)?|comment (aller|venir|se rendre|y aller|rejoindre|bouger)|depuis l aeroport)\b/,
    en: /\b(getting around|get around|how to get (around|there|to)|public transport|from the airport)\b/,
  },
  {
    intent: "kids",
    fr: /\b(avec (des |les |mes |nos |un |une )?(enfants?|petits|bebes?|ados?|adolescents?)|en famille)\b/,
    en: /\b(with (kids|children|a baby|family)|family friendly|kid friendly)\b/,
  },
  {
    intent: "safety",
    fr: /\b(securite|securise(e)?|dangereu(x|se)|risques?|arnaques?|visas?|formalites?|passeport|vaccins?|vaccinations?|conditions d entree|douane)\b/,
    en: /\b(safe|safety|dangerous|scams?|visas?|passport|vaccines?|vaccinations?|entry requirements)\b/,
  },
  {
    intent: "practical",
    fr: /\b(monnaie|devise|langues? (parlees?|officielles?)|quelle langue|fuseau horaire|decalage horaire|infos? pratiques|informations pratiques)\b/,
    en: /\b(currency|what language|languages spoken|time zone|practical info)\b/,
  },
  {
    intent: "overview",
    fr: /\b(presente moi|parle moi de|c est comment|fiche (de |sur )?|guide (de |sur )?|que savoir sur|infos sur|informations sur|decouvrir)\b/,
    en: /\b(tell me about|what is .+ like|guide to|overview of)\b/,
  },
];

const QUESTION_START =
  /^(comment|pourquoi|quand|ou|quel|quelle|quels|quelles|est ce|combien|qui|que|quoi|peut on|faut il|dois je|y a t il|how|what|when|where|why|which|who|is|are|can|do|does|should)\b/;

function daysFrom(text: string) {
  const match = DAYS_PATTERN.exec(text);
  if (match) {
    const value = NUMBER_WORDS[match[1]] ?? Number(match[1]);
    const nights = /^n/.test(match[2]);
    const days = nights ? value + 1 : value;
    if (days >= 1 && days <= 30) return days;
  }
  if (WEEK_PATTERN.test(text)) return 7;
  if (WEEKEND_PATTERN.test(text)) return 2;
  return null;
}

export function detectQuestionIntent(input: string): DetectedQuestion {
  const raw = String(input ?? "").slice(0, 300);
  const text = normalizeQueryText(raw);
  const intents: QuestionIntent[] = [];
  let english = 0;
  let french = 0;
  const days = daysFrom(text);
  if (days !== null) intents.push("trip_days");
  if (days !== null && /\b(days?|nights?|week ?end|a week)\b/.test(text)) english += 1;
  for (const rule of RULES) {
    const fr = rule.fr.test(text);
    const en = rule.en.test(text);
    if (fr || en) intents.push(rule.intent);
    if (fr) french += 1;
    if (en && !fr) english += 1;
  }
  // « Lisbonne en 3 jours avec enfants » : le programme d'abord, les enfants en contrainte.
  return {
    intents: intents.slice(0, 3),
    days,
    question: raw.includes("?") || QUESTION_START.test(text),
    lang: english > french ? "en" : "fr",
  };
}

export const INTENT_LABELS: Record<QuestionIntent, string> = {
  trip_days: "programme sur plusieurs jours",
  things_to_do: "que faire",
  when_to_go: "quand partir",
  cost: "budget sur place",
  sleep: "où dormir",
  eat: "où manger",
  getting_around: "se déplacer",
  kids: "avec des enfants",
  safety: "sécurité et formalités",
  practical: "infos pratiques",
  overview: "présentation",
};

// Mots des formulations reconnues : retirés des mots-clés de la recherche
// pour ne pas chercher « jours » ou « cher » dans le texte des fiches.
const INTENT_WORDS = new Set(
  (
    "jour jours journee journees j day days nuit nuits night nights week end week-end weekend semaine " +
    "quand partir aller y visiter voyager meilleur meilleure meilleurs periode saison moment mois climat " +
    "cher chere chers couteux couteuse abordable cout vie niveau prix budget combien coute cela ca prevoir " +
    "dormir loger sejourner manger dejeuner diner specialite specialites plat plats typique typiques locale " +
    "comment se deplacer circuler deplacement deplacements transport transports commun publics rendre rejoindre " +
    "securite securise dangereux dangereuse risque risques arnaque arnaques visa visas formalite formalites " +
    "passeport vaccin vaccins vaccinations douane faut-il faut il monnaie devise langue langues fuseau horaire " +
    "decalage infos pratiques presente parle savoir fair fere " +
    "where stay sleep eat what when best time visit expensive cost living safe safety dangerous scams " +
    "passport currency language spoken zone things see must tell about like"
  ).split(" "),
);

export function stripIntentWords(keywords: string) {
  return keywords
    .split(" ")
    .filter((word) => word && !INTENT_WORDS.has(word))
    .join(" ");
}

const LEADING_PLACE =
  /^\s*([A-ZÀ-Ý][\p{L}'’-]+(?:[ -][A-ZÀ-Ý][\p{L}'’-]+){0,2})(?=\s+(?:en|in|avec|with|c['’]est|pour|for)\s|\s*[?:]|\s*$)/u;

/**
 * Nom de lieu en tête de question (« Avignon en 3 jours », « Coimbra c'est
 * cher ? ») pour les villes hors dictionnaire. Les mots interrogatifs et les
 * mots de formulation (« Visa pour… ») ne sont jamais pris pour une ville.
 */
export function leadingPlaceName(input: string) {
  const match = LEADING_PLACE.exec(String(input ?? "").normalize("NFC"));
  if (!match) return null;
  const words = normalizeQueryText(match[1]).split(" ");
  if (words.some((word) => word.length < 3 || INTENT_WORDS.has(word))) return null;
  if (QUESTION_START.test(words.join(" "))) return null;
  return { name: match[1].trim(), words };
}
