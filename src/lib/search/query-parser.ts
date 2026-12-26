// Compréhension simple d'une requête de voyage, sans IA : dictionnaires et
// règles. « resto pas cher à Lisbonne » → ville Lisbonne, catégorie
// restaurant, budget petit.

import { WORLD_MAP_HUBS } from "@/lib/world-map-hubs";

export type SearchKindFilter = "activity" | "restaurant" | "hotel";
export type SearchTheme = "culture" | "nature" | "loisirs";
export type BudgetPreference = "low" | "medium" | "high";

export type ParsedTravelQuery = {
  raw: string;
  /** Mots restants à chercher dans le texte des fiches. */
  keywords: string;
  city: string | null;
  country: string | null;
  latitude: number | null;
  longitude: number | null;
  kinds: SearchKindFilter[];
  themes: SearchTheme[];
  budget: BudgetPreference | null;
  /** Niveau maximal (1 = petit budget, 2 = moyen) transmis au moteur SQL. */
  budgetMax: 1 | 2 | null;
  wheelchair: boolean;
  openNow: boolean;
  children: boolean;
  /** Ce qui a été compris, pour l'expliquer à l'utilisateur. */
  understood: string[];
};

export function normalizeQueryText(value: string) {
  return value
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[’']/g, " ")
    .replace(/[^a-z0-9€$\s-]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

type Rule<T> = { value: T; patterns: RegExp[]; label: string };

// L'ordre compte : les expressions longues sont retirées avant les mots isolés.
const KIND_RULES: Rule<SearchKindFilter>[] = [
  {
    value: "restaurant",
    label: "restaurants",
    patterns: [
      /\b(restaurants?|restos?|restau|bistrots?|brasseries?|tavernes?|trattorias?|pizzerias?|cafes?|coffee|brunch|street food|ou manger|manger|dejeuner|diner|eat|food|tapas)\b/g,
    ],
  },
  {
    value: "hotel",
    label: "hébergements",
    patterns: [
      /\b(se loger|ou dormir|dormir|hotels?|hebergements?|logements?|auberges? de jeunesse|auberges?|hostels?|guest ?house|chambres? d hotes|campings?|sleep|stay)\b/g,
    ],
  },
  {
    value: "activity",
    label: "activités",
    patterns: [
      /\b(que faire|quoi faire|a faire|things to do|activites?|activities|attractions?|visites?|visiter|sorties?|sortir|excursions?)\b/g,
    ],
  },
];

const THEME_RULES: Rule<SearchTheme>[] = [
  {
    value: "culture",
    label: "culture",
    patterns: [
      /\b(culture|culturel(le)?s?|musees?|museums?|monuments?|patrimoine|histoire|historiques?|galeries?|gallery|eglises?|cathedrales?|chateaux?|palais|expositions?|art)\b/g,
    ],
  },
  {
    value: "nature",
    label: "nature",
    patterns: [
      /\b(nature|naturel(le)?s?|parcs?|parks?|jardins?|gardens?|plages?|beach(es)?|randonnees?|randos?|hiking|lacs?|montagnes?|cascades?|forets?|belvederes?|points? de vue|viewpoints?)\b/g,
    ],
  },
  {
    value: "loisirs",
    label: "loisirs",
    patterns: [/\b(loisirs?|piscines?|zoo|aquarium|parcs? d attractions?|theme park|spa)\b/g],
  },
];

const BUDGET_RULES: Rule<BudgetPreference>[] = [
  {
    value: "low",
    label: "petit budget",
    patterns: [
      /\b(pas cher(e|s|es)?|peu cher(e|s|es)?|bon marche|petit budget|petits prix|economiques?|abordables?|low cost|cheap|gratuit(e|s|es)?|free)\b/g,
    ],
  },
  {
    value: "medium",
    label: "budget moyen",
    patterns: [/\b(milieu de gamme|prix moyens?|budget moyen|mid range|raisonnables?)\b/g],
  },
  {
    value: "high",
    label: "haut de gamme",
    patterns: [
      /\b(luxe|luxueux|haut de gamme|chic|gastronomiques?|etoiles?|prestige|luxury|upscale|fine dining)\b/g,
    ],
  },
];

const WHEELCHAIR_PATTERN =
  /\b(accessibles?|accessibilite|fauteuil roulant|pmr|mobilite reduite|handicap(e|es)?|wheelchair)\b/g;
const OPEN_NOW_PATTERN =
  /\b(ouvert(?:e|s|es)? (maintenant|en ce moment|actuellement|tout de suite)|open now|open right now)\b/g;
const CUISINE_HINT =
  /\b(sushis?|ramen|pizzas?|burgers?|kebabs?|creperies?|crepes?|tacos?|curry|dim sum|vegan|vegetariens?|vegetarian|fruits de mer|seafood|poissons?|steak|bbq|barbecue|pho|bao|falafels?|couscous|tajine|paella|patisseries?|boulangeries?|glaces?|gelato)\b/g;
const CHILDREN_PATTERN = /\b(enfants?|en famille|famille|kids?|bebes?|children|family)\b/g;
const PRICE_PATTERN =
  /\b(moins de|max(imum)?|sous|under|less than)\s*(\d{1,4})\s*(€|eur|euros?|\$|usd|dollars?)?/g;

const STOP_WORDS = new Set(
  (
    "a au aux avec ce ces cet cette chez dans de des du en et for in is je j la le les leur leurs ma me mes moi mon " +
    "near nous of on ou par pour pres proche qu que quel quelle quels quelles qui sur the to ton tu un une vers " +
    "veux voudrais cherche cherchons trouve trouver bon bons bonne bonnes meilleur meilleure meilleurs meilleures " +
    "best good nice sympa sympas idee idees conseil conseils recommande recommandation recommandations " +
    "est sont il y peux peut faire voir quoi ville centre city " +
    // Articles étrangers fréquents dans les noms de lieux : trop courts pour discriminer.
    "do da dos das del della di el los las il lo"
  ).split(" "),
);

type CityEntry = {
  city: string;
  country: string;
  lat: number;
  lng: number;
  pattern: RegExp;
};

// Noms étrangers courants vers le nom français des hubs.
const CITY_ALIASES: Record<string, string[]> = {
  Lisbonne: ["lisbon", "lisboa"],
  Barcelone: ["barcelona"],
  Londres: ["london"],
  Rome: ["roma"],
  Venise: ["venice", "venezia"],
  Florence: ["firenze"],
  Milan: ["milano"],
  Naples: ["napoli"],
  Séville: ["sevilla", "seville"],
  Vienne: ["vienna", "wien"],
  Munich: ["munchen", "muenchen"],
  Bruxelles: ["brussels", "brussel"],
  Genève: ["geneva", "geneve"],
  Athènes: ["athens", "athina"],
  Copenhague: ["copenhagen", "kobenhavn"],
  Prague: ["praha"],
  Varsovie: ["warsaw", "warszawa"],
  "Le Caire": ["cairo"],
  Marrakech: ["marrakesh"],
  "New York": ["nyc", "new york city"],
  Mexico: ["mexico city", "ciudad de mexico"],
  Singapour: ["singapore"],
  "Cape Town": ["le cap"],
  Pékin: ["beijing", "pekin"],
  Edimbourg: ["edinburgh"],
  Cracovie: ["krakow", "cracow"],
};

// Villes fréquentes absentes des hubs de la carte.
const EXTRA_CITIES: Array<{ city: string; country: string; lat: number; lng: number }> = [
  { city: "Porto", country: "Portugal", lat: 41.1579, lng: -8.6291 },
  { city: "Marseille", country: "France", lat: 43.2965, lng: 5.3698 },
  { city: "Bordeaux", country: "France", lat: 44.8378, lng: -0.5792 },
  { city: "Toulouse", country: "France", lat: 43.6047, lng: 1.4442 },
  { city: "Nantes", country: "France", lat: 47.2184, lng: -1.5536 },
  { city: "Strasbourg", country: "France", lat: 48.5734, lng: 7.7521 },
  { city: "Lille", country: "France", lat: 50.6292, lng: 3.0573 },
  { city: "Nice", country: "France", lat: 43.7102, lng: 7.262 },
  { city: "Florence", country: "Italie", lat: 43.7696, lng: 11.2558 },
  { city: "Venise", country: "Italie", lat: 45.4408, lng: 12.3155 },
  { city: "Naples", country: "Italie", lat: 40.8518, lng: 14.2681 },
  { city: "Séville", country: "Espagne", lat: 37.3891, lng: -5.9845 },
  { city: "Valence", country: "Espagne", lat: 39.4699, lng: -0.3763 },
  { city: "Munich", country: "Allemagne", lat: 48.1351, lng: 11.582 },
  { city: "Cracovie", country: "Pologne", lat: 50.0647, lng: 19.945 },
  { city: "Edimbourg", country: "Royaume-Uni", lat: 55.9533, lng: -3.1883 },
  { city: "Kyoto", country: "Japon", lat: 35.0116, lng: 135.7681 },
];

function editDistance(a: string, b: string) {
  const row = Array.from({ length: b.length + 1 }, (_, index) => index);
  for (let i = 1; i <= a.length; i += 1) {
    let previous = row[0];
    row[0] = i;
    for (let j = 1; j <= b.length; j += 1) {
      const current = row[j];
      row[j] = Math.min(row[j] + 1, row[j - 1] + 1, previous + (a[i - 1] === b[j - 1] ? 0 : 1));
      previous = current;
    }
  }
  return row[b.length];
}

/**
 * Ville connue la plus proche d'un mot mal orthographié (« lisbone » →
 * Lisbonne). Prudent : mots d'au moins 6 lettres, une faute (deux à partir
 * de 8 lettres), et un seul candidat possible.
 */
export function suggestCity(word: string) {
  const token = normalizeQueryText(word);
  if (token.length < 6 || /\s|\d/.test(token)) return null;
  const limit = token.length >= 8 ? 2 : 1;
  let best: { city: string; country: string; lat: number; lng: number; distance: number } | null =
    null;
  let tie = false;
  for (const hub of [...WORLD_MAP_HUBS, ...EXTRA_CITIES]) {
    for (const name of [hub.city, ...(CITY_ALIASES[hub.city] ?? [])]) {
      const candidate = normalizeQueryText(name);
      if (Math.abs(candidate.length - token.length) > limit) continue;
      const distance = editDistance(token, candidate);
      // Nom exact : déjà reconnu par l'analyse normale, rien à corriger.
      if (distance === 0) return null;
      if (distance > limit) continue;
      if (best && distance === best.distance && best.city !== hub.city) tie = true;
      if (!best || distance < best.distance) {
        best = { city: hub.city, country: hub.country, lat: hub.lat, lng: hub.lng, distance };
        tie = false;
      }
    }
  }
  return best && !tie ? best : null;
}

function cityPattern(name: string) {
  const escaped = normalizeQueryText(name)
    .replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
    .replace(/ /g, "\\s+");
  return new RegExp(`(?:^|\\s)${escaped}(?=\\s|$)`);
}

let cityIndex: CityEntry[] | null = null;
function getCityIndex() {
  if (cityIndex) return cityIndex;
  const entries: CityEntry[] = [];
  for (const hub of [...WORLD_MAP_HUBS, ...EXTRA_CITIES]) {
    const names = [hub.city, ...(CITY_ALIASES[hub.city] ?? [])];
    for (const name of names) {
      entries.push({
        city: hub.city,
        country: hub.country,
        lat: hub.lat,
        lng: hub.lng,
        pattern: cityPattern(name),
      });
    }
  }
  // Les noms les plus longs d'abord (« San Francisco » avant « San »).
  cityIndex = entries.sort((a, b) => b.pattern.source.length - a.pattern.source.length);
  return cityIndex;
}

// Noms qui sont aussi des mots courants : il faut « à Nice », « in Nice »…
const AMBIGUOUS_CITY_NAMES = new Set(["Nice"]);

function afterPreposition(text: string, pattern: RegExp) {
  const match = pattern.exec(text);
  if (!match) return false;
  const before = text
    .slice(0, match.index + (match[0].startsWith(" ") ? 1 : 0))
    .trim()
    .split(" ")
    .pop();
  return ["a", "au", "de", "in", "to", "near", "vers", "sur", "pres"].includes(before ?? "");
}

function titleCase(value: string) {
  return value.replace(
    /(^|[\s-])([a-z])/g,
    (_, sep: string, letter: string) => sep + letter.toUpperCase(),
  );
}

function applyRules<T>(text: string, rules: Rule<T>[]) {
  const found: Rule<T>[] = [];
  let rest = text;
  for (const rule of rules) {
    let matched = false;
    for (const pattern of rule.patterns) {
      pattern.lastIndex = 0;
      if (pattern.test(rest)) {
        matched = true;
        pattern.lastIndex = 0;
        rest = rest.replace(pattern, " ");
      }
    }
    if (matched) found.push(rule);
  }
  return { found, rest };
}

function stripPattern(text: string, pattern: RegExp) {
  pattern.lastIndex = 0;
  const matched = pattern.test(text);
  pattern.lastIndex = 0;
  return { matched, rest: matched ? text.replace(pattern, " ") : text };
}

export function parseTravelQuery(input: string): ParsedTravelQuery {
  const raw = String(input ?? "").slice(0, 300);
  let text = ` ${normalizeQueryText(raw)} `;
  const understood: string[] = [];

  // 1. Ville connue (hubs + alias), sinon « à / in + Nom » capturé tel quel.
  let city: string | null = null;
  let country: string | null = null;
  let latitude: number | null = null;
  let longitude: number | null = null;
  for (const entry of getCityIndex()) {
    if (AMBIGUOUS_CITY_NAMES.has(entry.city) && !afterPreposition(text, entry.pattern)) continue;
    if (entry.pattern.test(text)) {
      city = entry.city;
      country = entry.country;
      latitude = entry.lat;
      longitude = entry.lng;
      text = text.replace(entry.pattern, " ");
      break;
    }
  }
  if (!city) {
    const original = raw.normalize("NFC");
    const capture = original.match(
      /(?:^|\s)(?:à|a|in|near|près de|vers)\s+([A-ZÀ-Ý][\p{L}'-]+(?:\s+[A-ZÀ-Ý][\p{L}'-]+){0,2})/u,
    );
    if (capture) {
      city = capture[1].trim();
      text = text.replace(cityPattern(city), " ");
    }
  }
  if (city) understood.push(`ville : ${city}`);

  // 2. Budget chiffré (« moins de 20 € »), puis expressions de budget.
  let budget: BudgetPreference | null = null;
  let amount: number | null = null;
  PRICE_PATTERN.lastIndex = 0;
  const price = PRICE_PATTERN.exec(text);
  if (price) {
    amount = Number(price[3]);
    text = text.replace(PRICE_PATTERN, " ");
  }

  const budgetRules = applyRules(text, BUDGET_RULES);
  text = budgetRules.rest;
  if (budgetRules.found.length) budget = budgetRules.found[0].value;

  // 3. Contraintes.
  const wheelchair = stripPattern(text, WHEELCHAIR_PATTERN);
  text = wheelchair.rest;
  const openNow = stripPattern(text, OPEN_NOW_PATTERN);
  text = openNow.rest;
  const children = stripPattern(text, CHILDREN_PATTERN);
  text = children.rest;

  // 4. Catégories et thèmes.
  const kindRules = applyRules(text, KIND_RULES);
  text = kindRules.rest;
  const themeRules = applyRules(text, THEME_RULES);
  text = themeRules.rest;
  const kinds = kindRules.found.map((rule) => rule.value);
  const themes = themeRules.found.map((rule) => rule.value);
  if (themes.length && !kinds.length) kinds.push("activity");
  // Un type de cuisine implique un restaurant ; le mot reste un mot-clé.
  CUISINE_HINT.lastIndex = 0;
  const cuisineHint = !kinds.length && CUISINE_HINT.test(text);
  if (cuisineHint) kinds.push("restaurant");

  if (amount !== null && !budget) {
    const isHotel = kinds.length === 1 && kinds[0] === "hotel";
    const lowCeiling = isHotel ? 80 : 20;
    const mediumCeiling = isHotel ? 180 : 60;
    budget = amount <= lowCeiling ? "low" : amount <= mediumCeiling ? "medium" : null;
  }

  for (const rule of kindRules.found) understood.push(rule.label);
  if (cuisineHint) understood.push("restaurants (type de cuisine)");
  for (const rule of themeRules.found) understood.push(rule.label);
  if (budget) understood.push(BUDGET_RULES.find((rule) => rule.value === budget)?.label ?? budget);
  if (amount !== null) understood.push(`prix visé : ${amount}`);
  if (wheelchair.matched) understood.push("accessible en fauteuil roulant");
  if (openNow.matched) understood.push("ouvert maintenant");
  if (children.matched) understood.push("avec des enfants");

  const keywords = text
    .split(/\s+/)
    .filter((word) => word.length >= 2 && !STOP_WORDS.has(word) && !/^\d+$/.test(word))
    .slice(0, 8)
    .join(" ");

  return {
    raw,
    keywords,
    city: city ? (city === city.toLowerCase() ? titleCase(city) : city) : null,
    country,
    latitude,
    longitude,
    kinds: Array.from(new Set(kinds)),
    themes: Array.from(new Set(themes)),
    budget,
    budgetMax: budget === "low" ? 1 : budget === "medium" ? 2 : null,
    wheelchair: wheelchair.matched,
    openNow: openNow.matched,
    children: children.matched,
    understood,
  };
}
