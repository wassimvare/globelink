// Connecteur Wikivoyage (API MediaWiki) : fiches des sections « Voir »,
// « Faire », « Manger », « Se loger » (et leurs équivalents anglais), plus
// un résumé texte des sections « Aller » et « Circuler », de l'introduction,
// de « Comprendre » (et de son climat), des quartiers et de la sécurité,
// utilisés par les fiches villes. Contenu sous
// licence CC BY-SA 4.0 : chaque fiche garde la page d'origine, l'historique
// des auteurs et la licence.

import {
  addDaysIso,
  type Area,
  type CatalogKind,
  type CatalogRow,
  cleanText,
  type Fetcher,
  numberOrNull,
  politeFetch,
  slugify,
  validCoordinates,
  websiteUrl,
} from "./shared.ts";

export type WikivoyageLang = "fr" | "en";
export type SectionKey =
  | "see"
  | "do"
  | "eat"
  | "sleep"
  | "get_in"
  | "get_around"
  | "understand"
  | "districts"
  | "stay_safe";
/** Résumés texte gardés dans catalog_area_guides (fiches villes, infos pratiques). */
export type GuideSection =
  "get_in" | "get_around" | "intro" | "understand" | "climate" | "districts" | "stay_safe";

export const WIKIVOYAGE_LICENSE = "CC BY-SA 4.0";
export const WIKIVOYAGE_LICENSE_URL = "https://creativecommons.org/licenses/by-sa/4.0/";
const LISTING_VALIDITY_DAYS = 40;
const MAX_LISTINGS_PER_PAGE = 200;

const HEADINGS: Record<WikivoyageLang, Record<string, SectionKey>> = {
  fr: {
    voir: "see",
    faire: "do",
    manger: "eat",
    "se loger": "sleep",
    aller: "get_in",
    circuler: "get_around",
    comprendre: "understand",
    quartiers: "districts",
    sécurité: "stay_safe",
    "rester en sécurité": "stay_safe",
    "restez en sécurité": "stay_safe",
  },
  en: {
    see: "see",
    do: "do",
    eat: "eat",
    sleep: "sleep",
    "get in": "get_in",
    "get around": "get_around",
    understand: "understand",
    districts: "districts",
    "stay safe": "stay_safe",
  },
};

// Sous-section de « Comprendre » qui parle de la saison ou du climat.
const CLIMATE_HEADING =
  /^(climat|climate|quand partir|quand y aller|meilleure période|when to go|weather)\b/i;
// Sécurité rangée en sous-section (« Gérer le quotidien », « Vie pratique », « Cope »).
const SAFETY_HEADING = /^(sécurité|santé et sécurité|rester en sécurité|stay safe|safety)$/i;

// Nom du modèle de fiche → section. « listing » prend son type en paramètre.
const LISTING_TEMPLATES: Record<string, SectionKey | "listing"> = {
  voir: "see",
  faire: "do",
  manger: "eat",
  "se loger": "sleep",
  see: "see",
  do: "do",
  eat: "eat",
  sleep: "sleep",
  listing: "listing",
};

const TYPE_PARAM: Record<string, SectionKey> = {
  see: "see",
  voir: "see",
  do: "do",
  faire: "do",
  eat: "eat",
  manger: "eat",
  sleep: "sleep",
  "se loger": "sleep",
};

const KIND_BY_SECTION: Partial<Record<SectionKey, { kind: CatalogKind; category: string }>> = {
  see: { kind: "activity", category: "voir" },
  do: { kind: "activity", category: "faire" },
  eat: { kind: "restaurant", category: "restaurant" },
  sleep: { kind: "hotel", category: "hotel" },
};

export const SECTION_LABELS: Record<WikivoyageLang, Record<SectionKey, string>> = {
  fr: {
    see: "Voir",
    do: "Faire",
    eat: "Manger",
    sleep: "Se loger",
    get_in: "Aller",
    get_around: "Circuler",
    understand: "Comprendre",
    districts: "Quartiers",
    stay_safe: "Sécurité",
  },
  en: {
    see: "See",
    do: "Do",
    eat: "Eat",
    sleep: "Sleep",
    get_in: "Get in",
    get_around: "Get around",
    understand: "Understand",
    districts: "Districts",
    stay_safe: "Stay safe",
  },
};

/** Fin d'un modèle `{{…}}` qui commence à `start`, en tenant compte de l'imbrication. */
function templateEnd(text: string, start: number) {
  let depth = 0;
  for (let index = start; index < text.length - 1; index += 1) {
    const pair = text.slice(index, index + 2);
    if (pair === "{{") {
      depth += 1;
      index += 1;
    } else if (pair === "}}") {
      depth -= 1;
      index += 1;
      if (depth === 0) return index + 1;
    }
  }
  return -1;
}

/** Découpe les paramètres sur « | » au premier niveau (hors {{…}} et [[…]]). */
export function splitTemplateParams(inner: string) {
  const parts: string[] = [];
  let depth = 0;
  let current = "";
  for (let index = 0; index < inner.length; index += 1) {
    const pair = inner.slice(index, index + 2);
    if (pair === "{{" || pair === "[[") {
      depth += 1;
      current += pair;
      index += 1;
      continue;
    }
    if ((pair === "}}" || pair === "]]") && depth > 0) {
      depth -= 1;
      current += pair;
      index += 1;
      continue;
    }
    if (inner[index] === "|" && depth === 0) {
      parts.push(current);
      current = "";
      continue;
    }
    current += inner[index];
  }
  parts.push(current);
  return parts;
}

type Template = { name: string; positional: string[]; named: Record<string, string> };

function readTemplate(raw: string): Template {
  const [head, ...params] = splitTemplateParams(raw.slice(2, -2));
  const positional: string[] = [];
  const named: Record<string, string> = {};
  for (const param of params) {
    const eq = param.indexOf("=");
    const beforeNested = param.search(/\{\{|\[\[/);
    if (eq > 0 && (beforeNested === -1 || eq < beforeNested)) {
      named[param.slice(0, eq).trim().toLowerCase()] = param.slice(eq + 1).trim();
    } else {
      positional.push(param.trim());
    }
  }
  return { name: head.trim().toLowerCase().replace(/_/g, " "), positional, named };
}

function renderTemplate(template: Template): string {
  const p = template.positional.map((value) => renderWikitext(value));
  switch (template.name) {
    case "prix":
      return [p[0], p[1]].filter(Boolean).join(" ");
    case "heure":
      if (p[0] && p[1]) return `${p[0]} h ${p[1]}`;
      if (p[0]) return `${p[0]} h`;
      return p[1] ? `${p[1]} min` : "";
    case "horaire": {
      const days = [p[0], p[1]].filter(Boolean).join("–");
      const from = p[2] ? `${p[2]} h${p[3] ? ` ${p[3]}` : ""}` : "";
      const to = p[4] ? `${p[4]} h${p[5] ? ` ${p[5]}` : ""}` : "";
      return [days, [from, to].filter(Boolean).join("–")].filter(Boolean).join(" ");
    }
    case "w":
    case "lang":
    case "nom local":
    case "dans":
      return p[p.length - 1] ?? "";
    case "iata":
    case "oaci":
    case "unité":
      return p.join(" ");
    case "km":
    case "m":
    case "mi":
      return p[0] ? `${p[0]} ${template.name}` : "";
    case "marker":
      return renderWikitext(template.named.name ?? "");
    default:
      return "";
  }
}

/** Texte lisible à partir du wikicode (liens, gras, modèles courants). */
export function renderWikitext(input: string): string {
  let text = input
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/<ref[^>]*\/>/gi, "")
    .replace(/<ref[\s\S]*?<\/ref>/gi, "");
  // Modèles, de l'intérieur vers l'extérieur.
  for (let guard = 0; guard < 50 && text.includes("{{"); guard += 1) {
    const start = text.lastIndexOf("{{");
    const end = text.indexOf("}}", start);
    if (end === -1) break;
    const raw = text.slice(start, end + 2);
    text = text.slice(0, start) + renderTemplate(readTemplate(raw)) + text.slice(end + 2);
  }
  return text
    .replace(
      /\[\[(?:file|fichier|image|category|catégorie):[^\]]*(?:\[\[[^\]]*\]\][^\]]*)*\]\]/gi,
      "",
    )
    .replace(/\[\[[^\]|]*\|([^\]]*)\]\]/g, "$1")
    .replace(/\[\[([^\]]*)\]\]/g, "$1")
    .replace(/\[https?:\/\/[^\s\]]+\s+([^\]]+)\]/g, "$1")
    .replace(/\[https?:\/\/[^\]]+\]/g, "")
    .replace(/'''|''/g, "")
    .replace(/<br\s*\/?>/gi, " ")
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/[ \t]+/g, " ")
    .replace(/ *\n */g, "\n")
    .trim();
}

/** Sections de niveau 2 reconnues (les sous-sections restent dans leur parent). */
export function splitSections(wikitext: string, lang: WikivoyageLang) {
  const sections = new Map<SectionKey, { heading: string; body: string }>();
  const pattern = /^==([^=].*?)==\s*$/gm;
  const headings = Array.from(wikitext.matchAll(pattern));
  headings.forEach((match, index) => {
    const heading = match[1].trim();
    const key = HEADINGS[lang][heading.toLowerCase()];
    if (!key || sections.has(key)) return;
    const start = (match.index ?? 0) + match[0].length;
    const end = headings[index + 1]?.index ?? wikitext.length;
    sections.set(key, { heading, body: wikitext.slice(start, end) });
  });
  return sections;
}

export type WikivoyageListing = {
  section: SectionKey;
  name: string;
  alt: string | null;
  latitude: number | null;
  longitude: number | null;
  url: string | null;
  address: string | null;
  hours: string | null;
  price: string | null;
  description: string | null;
  wikidata: string | null;
  image: string | null;
  lastEdit: string | null;
};

function param(named: Record<string, string>, ...keys: string[]) {
  for (const key of keys) {
    const value = named[key];
    if (value !== undefined && value.trim()) return value.trim();
  }
  return "";
}

/** Fiches (modèles voir/faire/manger/se loger/listing) d'une section. */
export function extractListings(body: string, section: SectionKey): WikivoyageListing[] {
  const listings: WikivoyageListing[] = [];
  let cursor = 0;
  while (cursor < body.length) {
    const start = body.indexOf("{{", cursor);
    if (start === -1) break;
    const end = templateEnd(body, start);
    if (end === -1) break;
    const template = readTemplate(body.slice(start, end));
    cursor = end;
    const mapped = LISTING_TEMPLATES[template.name];
    if (!mapped) continue;
    const typed =
      mapped === "listing"
        ? (TYPE_PARAM[param(template.named, "type").toLowerCase()] ?? section)
        : mapped;
    if (!KIND_BY_SECTION[typed]) continue;
    const name = cleanText(renderWikitext(param(template.named, "nom", "name")), 180);
    if (name.length < 2) continue;
    const latitude = numberOrNull(param(template.named, "latitude", "lat"));
    const longitude = numberOrNull(param(template.named, "longitude", "long", "lon"));
    const located = validCoordinates(latitude, longitude);
    const wikidata =
      param(template.named, "wikidata")
        .match(/^Q\d+$/i)?.[0]
        .toUpperCase() ?? null;
    listings.push({
      section: typed,
      name,
      alt: cleanText(renderWikitext(param(template.named, "alt")), 180) || null,
      latitude: located ? latitude : null,
      longitude: located ? longitude : null,
      url: websiteUrl(param(template.named, "url", "site")),
      address: cleanText(renderWikitext(param(template.named, "adresse", "address")), 240) || null,
      hours: cleanText(renderWikitext(param(template.named, "horaire", "hours")), 240) || null,
      price: cleanText(renderWikitext(param(template.named, "prix", "price")), 160) || null,
      description:
        cleanText(renderWikitext(param(template.named, "description", "content")), 900) || null,
      wikidata,
      image: cleanText(param(template.named, "image"), 240) || null,
      lastEdit:
        param(template.named, "mise à jour", "lastedit").match(/^\d{4}-\d{2}-\d{2}$/)?.[0] ?? null,
    });
  }
  return listings;
}

/** Résumé texte d'une section pratique (« Aller », « Circuler »). */
export function practicalSummary(body: string, maxLength = 1500) {
  const withoutListings = body.replace(/\{\{\s*(aller|go|listing|marker)[\s\S]*?\n\}\}/gi, "");
  const text = renderWikitext(withoutListings)
    .replace(/^=+\s*(.*?)\s*=+$/gm, "$1 :")
    .replace(/^[*#:-]+\s*/gm, "• ")
    .replace(/^•\s*$/gm, "")
    .replace(/\n{2,}/g, "\n")
    .trim();
  if (text.length <= maxLength) return text;
  const cut = text.slice(0, maxLength);
  const lastStop = Math.max(cut.lastIndexOf(". "), cut.lastIndexOf(".\n"));
  return `${cut.slice(0, lastStop > maxLength * 0.5 ? lastStop + 1 : maxLength).trim()} …`;
}

export function wikivoyagePageUrl(lang: WikivoyageLang, title: string) {
  return `https://${lang}.wikivoyage.org/wiki/${encodeURIComponent(title.replace(/ /g, "_"))}`;
}

export type WikivoyagePage = {
  pageId: number;
  title: string;
  url: string;
  revisionId: number;
  timestamp: string;
  wikitext: string;
};

/** Récupère le wikicode d'une page (API MediaWiki, maxlag respecté). */
export async function fetchWikivoyagePage(
  fetcher: Fetcher,
  lang: WikivoyageLang,
  title: string,
  userAgent: string,
): Promise<WikivoyagePage | null> {
  const url = new URL(`https://${lang}.wikivoyage.org/w/api.php`);
  for (const [key, value] of Object.entries({
    action: "query",
    prop: "revisions|info",
    inprop: "url",
    rvprop: "content|ids|timestamp",
    rvslots: "main",
    titles: title,
    redirects: "1",
    format: "json",
    formatversion: "2",
    maxlag: "5",
  }))
    url.searchParams.set(key, value);
  const response = await politeFetch(fetcher, url.toString(), {
    userAgent,
    accept: "application/json",
  });
  const json = (await response.json()) as {
    error?: { code?: string; info?: string };
    query?: { pages?: Array<Record<string, any>> };
  };
  if (json.error) throw new Error(`wikivoyage ${json.error.code ?? "erreur"}`);
  const page = json.query?.pages?.[0];
  if (!page || page.missing || page.invalid) return null;
  const revision = page.revisions?.[0];
  const wikitext = revision?.slots?.main?.content;
  if (typeof wikitext !== "string") return null;
  return {
    pageId: Number(page.pageid),
    title: String(page.title),
    url: typeof page.fullurl === "string" ? page.fullurl : wikivoyagePageUrl(lang, page.title),
    revisionId: Number(revision.revid),
    timestamp: String(revision.timestamp ?? ""),
    wikitext,
  };
}

/** Texte avant le premier titre (introduction de l'article). */
export function leadSection(wikitext: string) {
  const first = wikitext.search(/^==[^=]/m);
  return first === -1 ? wikitext : wikitext.slice(0, first);
}

/** Première sous-section (niveau 3 ou plus) dont le titre correspond. */
export function findSubsection(body: string, heading: RegExp) {
  // Tous les titres bornent la sous-section ; seuls les niveaux 3+ sont candidats.
  const headings = Array.from(body.matchAll(/^(==+)\s*(.*?)\s*==+\s*$/gm));
  for (const [index, match] of headings.entries()) {
    if (match[1].length < 3 || !heading.test(match[2])) continue;
    const start = (match.index ?? 0) + match[0].length;
    const end = headings[index + 1]?.index ?? body.length;
    return { heading: match[2], body: body.slice(start, end) };
  }
  return null;
}

/** Sous-section « Climat » / « Quand partir » d'une section, si elle existe. */
export function climateSubsection(body: string) {
  return findSubsection(body, CLIMATE_HEADING);
}

const GUIDE_LIMITS: Record<GuideSection, number> = {
  get_in: 1500,
  get_around: 1500,
  intro: 900,
  understand: 1500,
  climate: 1200,
  districts: 1500,
  stay_safe: 1500,
};

export type PracticalGuide = {
  section: GuideSection;
  heading: string;
  text: string;
  sourceUrl: string;
};

/** Normalise une page Wikivoyage vers le schéma du catalogue. */
export function wikivoyageRows(
  page: WikivoyagePage,
  lang: WikivoyageLang,
  area: Area,
  now = new Date(),
): { rows: CatalogRow[]; guides: PracticalGuide[] } {
  const sections = splitSections(page.wikitext, lang);
  const rows: CatalogRow[] = [];
  const seen = new Map<string, number>();
  const historyUrl = `${page.url}${page.url.includes("?") ? "&" : "?"}action=history`;
  for (const key of ["see", "do", "eat", "sleep"] as const) {
    const section = sections.get(key);
    if (!section) continue;
    const anchor = `${page.url}#${encodeURIComponent(section.heading.replace(/ /g, "_"))}`;
    for (const listing of extractListings(section.body, key)) {
      if (rows.length >= MAX_LISTINGS_PER_PAGE) break;
      const mapped = KIND_BY_SECTION[listing.section];
      if (!mapped) continue;
      const base = slugify(listing.name);
      const count = (seen.get(base) ?? 0) + 1;
      seen.set(base, count);
      const externalId = `${lang}:${page.pageId}:${base}${count > 1 ? `-${count}` : ""}`.slice(
        0,
        180,
      );
      rows.push({
        provider: "wikivoyage",
        external_id: externalId,
        kind: mapped.kind,
        slug: `${base}-wv-${lang}-${page.pageId}${count > 1 ? `-${count}` : ""}`.slice(0, 210),
        title: listing.name,
        description: listing.description,
        category: mapped.category,
        city: area.city,
        country: area.country,
        country_code: area.country_code,
        latitude: listing.latitude,
        longitude: listing.longitude,
        image_url: null,
        source_url: anchor,
        booking_url: listing.url,
        price_amount: null,
        currency: null,
        price_text: listing.price ? `${listing.price} (indicatif, à vérifier)` : null,
        rating: null,
        reviews_count: 0,
        opening_hours: listing.hours,
        tags: {
          wikivoyage_lang: lang,
          wikivoyage_page: page.title,
          wikivoyage_section: listing.section,
          wikivoyage_section_label: SECTION_LABELS[lang][listing.section],
          wikivoyage_revision: page.revisionId,
          wikivoyage_history_url: historyUrl,
          wikivoyage_authors:
            lang === "fr" ? "Contributeurs Wikivoyage" : "Wikivoyage contributors",
          wikivoyage_last_edit: listing.lastEdit,
          license: WIKIVOYAGE_LICENSE,
          license_url: WIKIVOYAGE_LICENSE_URL,
          alt_name: listing.alt,
          address: listing.address,
          website: listing.url,
          wikidata: listing.wikidata,
          wikimedia_commons: listing.image ? `File:${listing.image}` : null,
          hours_text: listing.hours,
          source_strategy: "open-sources-v1",
        },
        area_id: area.id,
        fetched_at: now.toISOString(),
        valid_until: addDaysIso(LISTING_VALIDITY_DAYS, now),
        published: true,
        admin_hidden: false,
      });
    }
  }
  const guides: PracticalGuide[] = [];
  const anchorUrl = (heading: string) =>
    `${page.url}#${encodeURIComponent(heading.replace(/ /g, "_"))}`;
  const addGuide = (key: GuideSection, heading: string, body: string, sourceUrl: string) => {
    const text = practicalSummary(body, GUIDE_LIMITS[key]);
    if (text.length < 40) return;
    guides.push({ section: key, heading, text, sourceUrl });
  };
  // « Aller » et « Circuler » d'abord : ce sont les seules rubriques connues
  // d'une base sans la migration des fiches villes.
  for (const key of ["get_in", "get_around"] as const) {
    const section = sections.get(key);
    if (section) addGuide(key, section.heading, section.body, anchorUrl(section.heading));
  }
  addGuide("intro", page.title, leadSection(page.wikitext), page.url);
  for (const key of ["understand", "districts", "stay_safe"] as const) {
    const section = sections.get(key);
    if (!section) continue;
    addGuide(key, section.heading, section.body, anchorUrl(section.heading));
    if (key === "understand") {
      const climate = climateSubsection(section.body);
      if (climate) addGuide("climate", climate.heading, climate.body, anchorUrl(climate.heading));
    }
  }
  if (!sections.has("stay_safe")) {
    const safety = findSubsection(page.wikitext, SAFETY_HEADING);
    if (safety) addGuide("stay_safe", safety.heading, safety.body, anchorUrl(safety.heading));
  }
  return { rows, guides };
}
