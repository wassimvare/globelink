// Modération des lieux proposés, sans IA : règles explicites. La décision
// finale reste toujours celle d'un administrateur (file de modération).

export type PlaceReviewInput = {
  name: string;
  category: string;
  country: string;
  city?: string | null;
  description?: string | null;
  lat: number;
  lng: number;
  imageUrl?: string | null;
};

export type PlaceEvidence = {
  placeFound: boolean;
  locationFound: boolean;
  label: string | null;
  distanceKm: number | null;
  provider: string;
};

export type DuplicateCandidate = {
  name: string;
  distanceKm: number;
  source: "communaute" | "catalogue";
};

export type RuleBasedPlaceReview = {
  status: "ok" | "review" | "block";
  recommendation: "approve" | "manual_review" | "reject";
  score: number;
  summary: string;
  flags: string[];
};

type Rule = { flag: string; pattern: RegExp; severity: "block" | "review"; reason: string };

// Mots interdits : contenus illégaux, sexuels, haineux (blocage), publicité abusive (contrôle).
export const FORBIDDEN_RULES: Rule[] = [
  {
    flag: "contenu_illegal",
    severity: "block",
    reason: "le texte évoque une activité illégale",
    pattern:
      /\b(vente de drogues?|dealers?|coca[iï]ne|hero[iï]ne|vente d'armes|armes à feu à vendre|faux papiers|faux documents?|escroquerie|piratage|contrefa[cç]ons?)\b/i,
  },
  {
    flag: "contenu_sexuel",
    severity: "block",
    reason: "le texte contient un contenu sexuel",
    pattern: /\b(sexe|sexuel(le)?s?|porn|porno|escorts?|prostitution|onlyfans|nude|nudit[ée])\b/i,
  },
  {
    flag: "haine_violence",
    severity: "review",
    reason: "le texte contient un propos haineux ou violent",
    pattern: /\b(racistes?|apologie|terroristes?|on va (te|vous) tuer|mort aux)\b/i,
  },
  {
    flag: "publicite_abusive",
    severity: "review",
    reason: "le texte ressemble à de la publicité ou du démarchage",
    pattern:
      /\b(code promo|promo code|casino en ligne|crypto|bitcoin|forex|gagnez|100 ?% gratuit|meilleur prix garanti|cliquez ici|whatsapp|telegram|contactez[- ]nous)\b/i,
  },
];

const EMAIL = /[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}/i;
const PHONE = /(?:\+|00)\d[\d .-]{7,}\d|\b0\d(?:[ .-]?\d{2}){4}\b/;
const URL_PATTERN = /\b(?:https?:\/\/|www\.)[^\s<>"')]+/gi;
const SHORTENERS = new Set([
  "bit.ly",
  "tinyurl.com",
  "t.co",
  "goo.gl",
  "cutt.ly",
  "is.gd",
  "ow.ly",
  "rebrand.ly",
  "shorturl.at",
  "tiny.cc",
  "s.id",
]);

/** Liens suspects : raccourcisseurs, http, adresse IP, punycode, trop de liens. */
export function suspiciousLinkReasons(text: string) {
  const links = Array.from(text.matchAll(URL_PATTERN)).map((match) => match[0]);
  const reasons = new Set<string>();
  if (links.length > 2) reasons.add("trop de liens");
  for (const raw of links) {
    let url: URL;
    try {
      url = new URL(raw.startsWith("www.") ? `https://${raw}` : raw);
    } catch {
      reasons.add("lien illisible");
      continue;
    }
    const host = url.hostname.toLowerCase();
    if (url.protocol === "http:") reasons.add("lien non sécurisé (http)");
    if (SHORTENERS.has(host.replace(/^www\./, ""))) reasons.add("lien raccourci");
    if (/^\d{1,3}(\.\d{1,3}){3}$/.test(host) || host.includes(":"))
      reasons.add("adresse IP au lieu d'un domaine");
    if (host.split(".").some((label) => label.startsWith("xn--")))
      reasons.add("domaine en punycode");
    if (url.username || url.password) reasons.add("identifiants dans le lien");
  }
  return Array.from(reasons);
}

export function normalizeName(value: string) {
  return value
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

function bigrams(value: string) {
  const text = ` ${normalizeName(value)} `;
  const grams = new Set<string>();
  for (let index = 0; index < text.length - 1; index += 1) grams.add(text.slice(index, index + 2));
  return grams;
}

/** Similarité de Dice sur les bigrammes (0 à 1). */
export function nameSimilarity(a: string, b: string) {
  const left = bigrams(a);
  const right = bigrams(b);
  if (!left.size || !right.size) return 0;
  let shared = 0;
  for (const gram of left) if (right.has(gram)) shared += 1;
  return (2 * shared) / (left.size + right.size);
}

export function haversineKm(a: { lat: number; lng: number }, b: { lat: number; lng: number }) {
  const toRad = Math.PI / 180;
  const dLat = (b.lat - a.lat) * toRad;
  const dLng = (b.lng - a.lng) * toRad;
  const s =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(a.lat * toRad) * Math.cos(b.lat * toRad) * Math.sin(dLng / 2) ** 2;
  return 2 * 6371 * Math.asin(Math.min(1, Math.sqrt(s)));
}

/** Doublon probable : nom proche (≥ 0,75) à moins de 300 m. */
export function findDuplicates(
  input: Pick<PlaceReviewInput, "name" | "lat" | "lng">,
  candidates: Array<{
    name: string;
    lat: number | null;
    lng: number | null;
    source: DuplicateCandidate["source"];
  }>,
): DuplicateCandidate[] {
  return candidates
    .flatMap((candidate) => {
      if (candidate.lat === null || candidate.lng === null) return [];
      const distance = haversineKm(input, { lat: candidate.lat, lng: candidate.lng });
      if (distance > 0.3 || nameSimilarity(input.name, candidate.name) < 0.75) return [];
      return [
        {
          name: candidate.name,
          distanceKm: Math.round(distance * 1000) / 1000,
          source: candidate.source,
        },
      ];
    })
    .slice(0, 3);
}

function clamp(value: number) {
  return Math.min(100, Math.max(0, Math.round(value)));
}

export function reviewPlaceByRules(
  input: PlaceReviewInput,
  evidence: PlaceEvidence,
  duplicates: DuplicateCandidate[] = [],
): RuleBasedPlaceReview {
  const flags = new Set<string>(["analyse_regles"]);
  const reasons: string[] = [];
  let score = evidence.placeFound ? 78 : evidence.locationFound ? 62 : 38;
  let block = false;
  let review = false;
  const text = [input.name, input.city, input.description].filter(Boolean).join(" ");

  for (const rule of FORBIDDEN_RULES) {
    if (!rule.pattern.test(text)) continue;
    flags.add(rule.flag);
    reasons.push(rule.reason);
    if (rule.severity === "block") block = true;
    else review = true;
  }

  if (EMAIL.test(text) || PHONE.test(text)) {
    flags.add("donnees_personnelles");
    reasons.push("le texte contient un e-mail ou un numéro de téléphone");
    review = true;
  }

  const links = suspiciousLinkReasons(input.description ?? "");
  if (links.length) {
    flags.add("lien_suspect");
    reasons.push(`lien suspect (${links.join(", ")})`);
    review = true;
    score -= 15;
  }

  if (Math.abs(input.lat) < 0.01 && Math.abs(input.lng) < 0.01) {
    flags.add("coordonnees_nulles");
    reasons.push("coordonnées 0,0 (position non renseignée)");
    review = true;
    score -= 30;
  } else if (evidence.distanceKm !== null) {
    if (evidence.distanceKm <= 5) {
      flags.add("coordonnees_coherentes");
      score += 5;
    } else if (evidence.distanceKm > 50) {
      flags.add("coordonnees_incoherentes");
      reasons.push(`coordonnées à ${evidence.distanceKm} km du lieu ou de la ville trouvés`);
      review = true;
      score -= 18;
    } else {
      flags.add("coordonnees_a_controler");
      score -= 6;
    }
  }

  if (duplicates.length) {
    flags.add(
      duplicates.some((item) => item.source === "catalogue")
        ? "deja_au_catalogue"
        : "doublon_probable",
    );
    reasons.push(
      `doublon probable de ${duplicates.map((item) => `« ${item.name} » (${Math.round(item.distanceKm * 1000)} m)`).join(", ")}`,
    );
    review = true;
    score -= 20;
  }

  const name = input.name.trim();
  if (name.length >= 6 && name === name.toUpperCase() && /[A-Z]/.test(name)) {
    flags.add("texte_a_verifier");
    score -= 4;
  }
  if (/(.)\1{4,}|[!?]{3,}/.test(text)) {
    flags.add("texte_a_verifier");
    score -= 4;
  }

  if (evidence.placeFound) flags.add("lieu_exact_confirme");
  else if (evidence.locationFound) flags.add("localite_confirmee");
  else flags.add("localisation_a_verifier");

  if ((input.description ?? "").trim().length >= 60) {
    flags.add("description_presente");
    score += 5;
  } else {
    flags.add("description_courte");
    score -= 6;
  }
  if (input.imageUrl) {
    flags.add("photo_presente");
    score += 3;
  } else flags.add("photo_absente");

  if (block) score = Math.min(score - 35, 25);
  const status: RuleBasedPlaceReview["status"] = block
    ? "block"
    : !review && evidence.placeFound && score >= 75
      ? "ok"
      : "review";
  const recommendation: RuleBasedPlaceReview["recommendation"] =
    status === "ok" ? "approve" : status === "block" ? "reject" : "manual_review";
  const recommendationFlag =
    recommendation === "approve"
      ? "recommandation_accepter"
      : recommendation === "reject"
        ? "recommandation_refuser"
        : "recommandation_verifier";

  const evidenceSentence = evidence.placeFound
    ? `Le nom correspond à un résultat public (${evidence.label}).`
    : evidence.locationFound
      ? `La localité est confirmée (${evidence.label}), pas le lieu exact.`
      : "Ni le lieu ni la localité n'ont été confirmés automatiquement.";
  const decision =
    status === "block"
      ? "REFUSER"
      : status === "ok"
        ? "ACCEPTER après contrôle rapide de la photo et de la description"
        : "VÉRIFIER MANUELLEMENT";

  return {
    status,
    recommendation,
    score: clamp(score),
    summary:
      `Recommandation automatique (règles, sans IA) : ${decision}. ${evidenceSentence}${reasons.length ? ` Points relevés : ${reasons.join(" ; ")}.` : ""} La décision finale revient à l'administrateur.`.slice(
        0,
        900,
      ),
    flags: [recommendationFlag, ...Array.from(flags)].slice(0, 12),
  };
}
