// Fiches villes GlobeLink : assemblage par règles (sans IA) d'une fiche par
// zone et par langue, à partir des données ouvertes déjà stockées :
// guides Wikivoyage (CC BY-SA 4.0), faits Wikidata (CC0) et lieux du
// catalogue (OpenStreetMap ODbL, Wikivoyage CC BY-SA, DATAtourisme Licence
// Ouverte). Rien n'est inventé : chaque texte est extrait d'une source
// stockée, qui garde son auteur, sa licence, son lien et sa date. Une rubrique
// sans donnée n'est pas créée.

export const CITY_SHEET_GENERATOR_VERSION = 1;
export const CITY_SHEET_LICENSE = "CC BY-SA 4.0";
export const CITY_SHEET_LICENSE_URL = "https://creativecommons.org/licenses/by-sa/4.0/deed.fr";

export type SheetLang = "fr" | "en";

export type SheetSectionKey =
  | "overview"
  | "when_to_go"
  | "getting_around"
  | "districts"
  | "highlights"
  | "eat"
  | "sleep"
  | "budget"
  | "safety"
  | "practical";

export type SheetSource = {
  id: string;
  label: string;
  url: string | null;
  historyUrl: string | null;
  author: string;
  license: string;
  licenseUrl: string | null;
  /** Date (AAAA-MM-JJ) à laquelle GlobeLink a relevé la donnée. */
  retrievedOn: string | null;
  revision: number | null;
};

export type SheetBlock = {
  heading: string | null;
  paragraphs: string[];
  bullets: string[];
  sourceId: string;
};

export type SheetItem = {
  id: string;
  kind: string;
  title: string;
  image_url: string | null;
  tags: Record<string, unknown>;
};

export type SheetEntry = {
  title: string;
  text: string | null;
  /** Texte copié tel quel de la source (prix, cuisine…), jamais calculé. */
  detail: string | null;
  slug: string | null;
  /** Date de la donnée (dernière mise à jour indiquée par la source, sinon relevé). */
  date: string | null;
  sourceId: string;
  item: SheetItem | null;
};

export type SheetLink = { label: string; url: string; description: string | null };

export type SheetSection = {
  key: SheetSectionKey;
  title: string;
  blocks: SheetBlock[];
  entries: SheetEntry[];
  links: SheetLink[];
  note: string | null;
};

export type CitySheetContent = {
  version: number;
  lang: SheetLang;
  city: string;
  country: string | null;
  sections: SheetSection[];
  sources: SheetSource[];
  license: { name: string; url: string };
  /** Date de relevé la plus récente parmi les sources utilisées. */
  dataUpdatedOn: string | null;
};

export type CitySheetInputs = {
  area: { id: string; city: string; country: string | null; country_code: string | null };
  facts: Record<string, any> | null;
  guides: Array<Record<string, any>>;
  items: Array<Record<string, any>>;
};

const TITLES: Record<SheetLang, Record<SheetSectionKey, string>> = {
  fr: {
    overview: "Présentation",
    when_to_go: "Quand partir",
    getting_around: "Se déplacer",
    districts: "Quartiers",
    highlights: "Incontournables",
    eat: "Manger",
    sleep: "Dormir",
    budget: "Budget",
    safety: "Sécurité et formalités",
    practical: "Infos pratiques",
  },
  en: {
    overview: "Overview",
    when_to_go: "When to go",
    getting_around: "Getting around",
    districts: "Districts",
    highlights: "Highlights",
    eat: "Eat",
    sleep: "Sleep",
    budget: "Budget",
    safety: "Safety and entry requirements",
    practical: "Practical information",
  },
};

const TEXTS = {
  fr: {
    getIn: "Y aller",
    getAround: "Sur place",
    budgetNote:
      "Prix recopiés des fiches Wikivoyage, tels qu'écrits par leurs contributeurs à la date indiquée. Ils sont indicatifs et peuvent avoir changé : vérifiez-les sur place.",
    safetyNote:
      "Les règles d'entrée, de visa et de santé dépendent de votre nationalité et de vos dates : vérifiez-les sur les sites officiels avant de partir.",
    population: "Population",
    currency: "Monnaie",
    languages: "Langues",
    timezone: "Fuseau horaire",
    website: "Site officiel",
    osm: "Contributeurs OpenStreetMap",
    wikidata: "Contributeurs Wikidata",
  },
  en: {
    getIn: "Getting there",
    getAround: "Getting around town",
    budgetNote:
      "Prices copied from Wikivoyage listings, as written by their contributors on the date shown. They are indicative and may have changed: check them locally.",
    safetyNote:
      "Entry, visa and health rules depend on your nationality and travel dates: check them on official websites before you leave.",
    population: "Population",
    currency: "Currency",
    languages: "Languages",
    timezone: "Time zone",
    website: "Official website",
    osm: "OpenStreetMap contributors",
    wikidata: "Wikidata contributors",
  },
} as const;

/** Liens officiels, comme la fiche « Avant de partir » : des liens, pas des règles. */
const OFFICIAL_LINKS: Record<SheetLang, SheetLink[]> = {
  fr: [
    {
      label: "Conseils aux voyageurs — France Diplomatie",
      url: "https://www.diplomatie.gouv.fr/fr/conseils-aux-voyageurs/conseils-par-pays-destination/",
      description: "Sécurité, formalités d'entrée et santé, pays par pays.",
    },
    {
      label: "Ariane — inscription des voyageurs",
      url: "https://pastel.diplomatie.gouv.fr/fildariane/",
      description: "Service officiel d'inscription des Français pendant un voyage.",
    },
    {
      label: "Voyages internationaux et santé — OMS",
      url: "https://www.who.int/health-topics/travel-and-health",
      description: "Recommandations sanitaires générales.",
    },
  ],
  en: [
    {
      label: "Foreign travel advice — GOV.UK",
      url: "https://www.gov.uk/foreign-travel-advice",
      description: "Safety, entry requirements and health, country by country.",
    },
    {
      label: "Travel advisories — U.S. Department of State",
      url: "https://travel.state.gov/content/travel/en/traveladvisories/traveladvisories.html",
      description: "Official advisories and entry information.",
    },
    {
      label: "Travel and health — WHO",
      url: "https://www.who.int/health-topics/travel-and-health",
      description: "General health recommendations.",
    },
  ],
};

const OPEN_PROVIDERS = new Set(["openstreetmap", "wikivoyage", "datatourisme"]);
// Tags recopiés pour afficher la photo et ses crédits (jamais l'URL brute).
const ITEM_TAG_KEYS =
  /^(catalog_image_[a-z_]+|license|license_url|wikimedia_commons|cuisine|wheelchair)$/;

function text(value: unknown, max = 4000) {
  return typeof value === "string" ? value.replace(/\s+/g, " ").trim().slice(0, max) : "";
}

function httpsUrl(value: unknown) {
  const raw = text(value, 1000);
  if (!raw) return null;
  try {
    const url = new URL(raw);
    return url.protocol === "https:" && !url.username && !url.password ? url.toString() : null;
  } catch {
    return null;
  }
}

function isoDay(value: unknown) {
  const raw = text(value, 40);
  const match = raw.match(/^(\d{4}-\d{2}-\d{2})/);
  return match ? match[1] : null;
}

function latest(dates: Array<string | null>) {
  return (
    dates
      .filter((date): date is string => Boolean(date))
      .sort()
      .pop() ?? null
  );
}

/** Retire le balisage qui aurait survécu au nettoyage du connecteur. */
export function cleanSheetText(value: string) {
  return value
    .replace(/\{\{[^{}]*\}\}/g, " ")
    .replace(/\[\[(?:[^\]|]*\|)?([^\]]*)\]\]/g, "$1")
    .replace(/\[https?:\/\/[^\s\]]+\s+([^\]]+)\]/g, "$1")
    .replace(/\[https?:\/\/[^\]]+\]/g, " ")
    .replace(/'{2,}/g, "")
    .replace(/<[^>]+>/g, " ")
    .replace(/={2,}/g, " ")
    .replace(/[{}[\]|]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

const SENTENCE_END = /(?<=[.!?…])\s+(?=[«"“(A-ZÀ-ÝÉ0-9])/u;

/** Premières phrases entières d'un texte, sans dépasser maxChars. */
export function firstSentences(value: string, maxSentences: number, maxChars: number) {
  const clean = cleanSheetText(value);
  if (!clean) return "";
  const sentences = clean.split(SENTENCE_END);
  let result = "";
  for (const sentence of sentences.slice(0, maxSentences)) {
    const next = result ? `${result} ${sentence}` : sentence;
    if (next.length > maxChars) break;
    result = next;
  }
  if (result) return result;
  // Première phrase trop longue : coupure sur un mot, signalée par « … ».
  const cut = clean.slice(0, maxChars);
  const space = cut.lastIndexOf(" ");
  return `${cut.slice(0, space > maxChars * 0.6 ? space : maxChars).trim()} …`;
}

/**
 * Découpe un résumé de guide (sortie de practicalSummary) en paragraphes et
 * puces. Les lignes « Titre : » des sous-sections sont des intertitres.
 */
export function splitGuideBody(body: string) {
  const paragraphs: string[] = [];
  const bullets: string[] = [];
  for (const rawLine of body.split("\n")) {
    const line = rawLine.trim();
    if (!line) continue;
    if (line.startsWith("•")) {
      // Listes imbriquées (« • • … ») : un seul niveau ; « En train : » seul est un intertitre.
      const bullet = cleanSheetText(line.replace(/^(?:•\s*)+/, ""));
      if (bullet.length >= 3 && !/^[^.!?]{1,60}\s?:$/.test(bullet)) bullets.push(bullet);
      continue;
    }
    if (/^[^.!?]{1,60}\s?:$/.test(line)) continue;
    const paragraph = cleanSheetText(line);
    if (paragraph.length >= 20) paragraphs.push(paragraph);
  }
  return { paragraphs, bullets };
}

function summaryBlock(
  body: string,
  sourceId: string,
  options: {
    heading?: string | null;
    sentences: number;
    chars: number;
    paragraphs?: number;
    bullets?: number;
    bulletChars?: number;
  },
): SheetBlock | null {
  const parts = splitGuideBody(body);
  const paragraphs = parts.paragraphs
    .slice(0, options.paragraphs ?? 1)
    .map((paragraph) => firstSentences(paragraph, options.sentences, options.chars))
    .filter((paragraph) => paragraph.length >= 20);
  const bullets = parts.bullets
    .slice(0, options.bullets ?? 0)
    .map((bullet) => firstSentences(bullet, 1, options.bulletChars ?? 180))
    .filter(Boolean);
  if (!paragraphs.length && !bullets.length) return null;
  return { heading: options.heading ?? null, paragraphs, bullets, sourceId };
}

function slugPart(value: string) {
  return value
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

/** Identifiant d'URL d'une fiche : nom de la ville, plus le pays en cas d'homonymie. */
export function citySheetSlug(city: string, countryCode?: string | null, homonym = false) {
  const base = slugPart(city).slice(0, 100) || "ville";
  const suffix = homonym && countryCode ? `-${slugPart(countryCode)}` : "";
  return `${base}${suffix}`;
}

function normalizedTitle(value: string) {
  return slugPart(value).replace(/-/g, "");
}

type SourceRegistry = {
  add: (source: SheetSource) => string;
  list: () => SheetSource[];
  used: Set<string>;
};

function sourceRegistry(): SourceRegistry {
  const sources = new Map<string, SheetSource>();
  return {
    used: new Set<string>(),
    add(source) {
      const existing = sources.get(source.id);
      if (!existing) sources.set(source.id, source);
      else existing.retrievedOn = latest([existing.retrievedOn, source.retrievedOn]) ?? null;
      return source.id;
    },
    list() {
      return Array.from(sources.values());
    },
  };
}

function guideSource(guide: Record<string, any>, lang: SheetLang): SheetSource {
  const pageUrl = httpsUrl(String(guide.source_url ?? "").split("#")[0]);
  return {
    id: `wikivoyage-${lang}`,
    label: `Wikivoyage — ${text(guide.page_title, 120)}`,
    url: pageUrl,
    historyUrl: httpsUrl(guide.history_url),
    author:
      text(guide.authors, 120) ||
      (lang === "fr" ? "Contributeurs Wikivoyage" : "Wikivoyage contributors"),
    license: text(guide.license, 40) || "CC BY-SA 4.0",
    licenseUrl: httpsUrl(guide.license_url) ?? "https://creativecommons.org/licenses/by-sa/4.0/",
    retrievedOn: isoDay(guide.fetched_at),
    revision: Number.isFinite(Number(guide.revision_id)) ? Number(guide.revision_id) : null,
  };
}

function itemSource(item: Record<string, any>, lang: SheetLang): SheetSource | null {
  const tags = (item.tags ?? {}) as Record<string, any>;
  const retrievedOn = isoDay(item.fetched_at);
  if (item.provider === "openstreetmap")
    return {
      id: "openstreetmap",
      label: "OpenStreetMap",
      url: "https://www.openstreetmap.org/copyright",
      historyUrl: null,
      author: TEXTS[lang].osm,
      license: "ODbL 1.0",
      licenseUrl: "https://opendatacommons.org/licenses/odbl/1-0/",
      retrievedOn,
      revision: null,
    };
  if (item.provider === "wikivoyage") {
    const pageLang = tags.wikivoyage_lang === "en" ? "en" : "fr";
    return {
      id: `wikivoyage-${pageLang}`,
      label: `Wikivoyage — ${text(tags.wikivoyage_page, 120) || text(item.title, 120)}`,
      url: httpsUrl(String(item.source_url ?? "").split("#")[0]),
      historyUrl: httpsUrl(tags.wikivoyage_history_url),
      author:
        text(tags.wikivoyage_authors, 120) ||
        (pageLang === "fr" ? "Contributeurs Wikivoyage" : "Wikivoyage contributors"),
      license: text(tags.license, 40) || "CC BY-SA 4.0",
      licenseUrl: httpsUrl(tags.license_url) ?? "https://creativecommons.org/licenses/by-sa/4.0/",
      retrievedOn,
      revision: Number.isFinite(Number(tags.wikivoyage_revision))
        ? Number(tags.wikivoyage_revision)
        : null,
    };
  }
  if (item.provider === "datatourisme")
    return {
      id: "datatourisme",
      label: "DATAtourisme",
      url: "https://www.datatourisme.fr/",
      historyUrl: null,
      author: text(tags.datatourisme_publisher, 120) || "Producteurs DATAtourisme",
      license: "Licence Ouverte 2.0",
      licenseUrl: "https://www.etalab.gouv.fr/licence-ouverte-open-licence/",
      retrievedOn,
      revision: null,
    };
  return null;
}

function hasFreePhoto(item: Record<string, any>) {
  const tags = (item.tags ?? {}) as Record<string, any>;
  return tags.catalog_image_status === "cached" && Boolean(tags.catalog_image_storage_path);
}

function sheetItem(item: Record<string, any>): SheetItem {
  const tags: Record<string, unknown> = {};
  for (const [key, value] of Object.entries((item.tags ?? {}) as Record<string, unknown>))
    if (ITEM_TAG_KEYS.test(key) && value !== null && value !== undefined) tags[key] = value;
  return {
    id: text(item.id, 80),
    kind: text(item.kind, 20),
    title: text(item.title, 180),
    image_url: hasFreePhoto(item) ? httpsUrl(item.image_url) : null,
    tags,
  };
}

/** Langue d'une fiche du catalogue : les fiches Wikivoyage ont la leur. */
function itemLang(item: Record<string, any>): SheetLang | null {
  if (item.provider !== "wikivoyage") return null;
  return item.tags?.wikivoyage_lang === "en" ? "en" : "fr";
}

function pickItems(
  items: Array<Record<string, any>>,
  lang: SheetLang,
  limit: number,
  score: (item: Record<string, any>) => number,
) {
  const seen = new Set<string>();
  return items
    .filter((item) => OPEN_PROVIDERS.has(item.provider) && text(item.title).length >= 2)
    .filter((item) => {
      const language = itemLang(item);
      return language === null || language === lang;
    })
    .map((item, index) => ({ item, index, score: score(item) }))
    .sort((a, b) => b.score - a.score || a.index - b.index)
    .filter(({ item }) => {
      const key = normalizedTitle(item.title);
      if (!key || seen.has(key)) return false;
      seen.add(key);
      return true;
    })
    .slice(0, limit)
    .map(({ item }) => item);
}

function entryFor(
  item: Record<string, any>,
  lang: SheetLang,
  registry: SourceRegistry,
  options: { detail?: string | null; withItem?: boolean } = {},
): SheetEntry | null {
  const source = itemSource(item, lang);
  if (!source) return null;
  const sourceId = registry.add(source);
  const description = text(item.description, 900);
  const tags = (item.tags ?? {}) as Record<string, any>;
  return {
    title: text(item.title, 180),
    text: description ? firstSentences(description, 1, 180) : null,
    detail: options.detail ?? null,
    slug: text(item.slug, 220) || null,
    date: isoDay(tags.wikivoyage_last_edit) ?? isoDay(item.fetched_at),
    sourceId,
    item: options.withItem ? sheetItem(item) : null,
  };
}

function section(
  lang: SheetLang,
  key: SheetSectionKey,
  parts: Partial<Omit<SheetSection, "key" | "title">>,
): SheetSection {
  return {
    key,
    title: TITLES[lang][key],
    blocks: parts.blocks ?? [],
    entries: parts.entries ?? [],
    links: parts.links ?? [],
    note: parts.note ?? null,
  };
}

export type BuiltCitySheet = {
  content: CitySheetContent;
  /** Rubriques présentes, dans l'ordre d'affichage. */
  sectionKeys: SheetSectionKey[];
  /** Assez de contenu propre à la ville pour être publiée. */
  publishable: boolean;
};

/** Assemble la fiche d'une zone dans une langue. Fonction pure. */
export function buildCitySheet(inputs: CitySheetInputs, lang: SheetLang): BuiltCitySheet {
  const registry = sourceRegistry();
  const sections: SheetSection[] = [];
  const guides = new Map<string, Record<string, any>>();
  for (const guide of inputs.guides ?? [])
    if (guide.lang === lang && typeof guide.body === "string") guides.set(guide.section, guide);
  const guideBlock = (key: string, options: Parameters<typeof summaryBlock>[2]) => {
    const guide = guides.get(key);
    if (!guide) return null;
    const block = summaryBlock(guide.body, `wikivoyage-${lang}`, options);
    if (block) registry.add(guideSource(guide, lang));
    return block;
  };

  // Présentation : introduction puis « Comprendre », premières phrases.
  const overview = [
    guideBlock("intro", { sentences: 3, chars: 420 }),
    guideBlock("understand", { sentences: 2, chars: 360 }),
  ].filter((block): block is SheetBlock => Boolean(block));
  if (overview.length) sections.push(section(lang, "overview", { blocks: overview }));

  // Quand partir : seulement si Wikivoyage a une sous-section climat / saison.
  const climate = guideBlock("climate", { sentences: 3, chars: 480, bullets: 4 });
  if (climate) sections.push(section(lang, "when_to_go", { blocks: [climate] }));

  const moving = [
    guideBlock("get_around", {
      heading: TEXTS[lang].getAround,
      sentences: 2,
      chars: 360,
      paragraphs: 2,
      bullets: 5,
    }),
    guideBlock("get_in", {
      heading: TEXTS[lang].getIn,
      sentences: 2,
      chars: 320,
      bullets: 4,
    }),
  ].filter((block): block is SheetBlock => Boolean(block));
  if (moving.length) sections.push(section(lang, "getting_around", { blocks: moving }));

  const districts = guideBlock("districts", {
    sentences: 2,
    chars: 320,
    bullets: 8,
    bulletChars: 180,
  });
  if (districts) sections.push(section(lang, "districts", { blocks: [districts] }));

  const items = inputs.items ?? [];
  const activities = pickItems(
    items.filter((item) => item.kind === "activity"),
    lang,
    8,
    (item) =>
      (hasFreePhoto(item) ? 4 : 0) +
      (text(item.description).length >= 40 ? 1 : 0) +
      (item.tags?.wikidata ? 1 : 0) +
      (item.provider === "wikivoyage" ? 1 : 0),
  );
  const highlightEntries = activities
    .map((item) => entryFor(item, lang, registry, { withItem: true }))
    .filter((entry): entry is SheetEntry => Boolean(entry));
  if (highlightEntries.length)
    sections.push(section(lang, "highlights", { entries: highlightEntries }));

  const byKind = (kind: string) =>
    pickItems(
      items.filter((item) => item.kind === kind),
      lang,
      6,
      (item) =>
        (item.provider === "wikivoyage" ? 2 : 0) + (text(item.description).length >= 40 ? 1 : 0),
    )
      .map((item) =>
        entryFor(item, lang, registry, {
          detail: text(item.tags?.cuisine, 80).replace(/;/g, ", ") || null,
        }),
      )
      .filter((entry): entry is SheetEntry => Boolean(entry));
  const eat = byKind("restaurant");
  if (eat.length) sections.push(section(lang, "eat", { entries: eat }));
  const sleep = byKind("hotel");
  if (sleep.length) sections.push(section(lang, "sleep", { entries: sleep }));

  // Budget : uniquement des prix écrits dans les fiches Wikivoyage.
  const priced = pickItems(
    items.filter((item) => item.provider === "wikivoyage" && text(item.price_text).length >= 2),
    lang,
    8,
    (item) => (item.kind === "hotel" ? 2 : item.kind === "restaurant" ? 1 : 0),
  )
    .map((item) => entryFor(item, lang, registry, { detail: text(item.price_text, 200) }))
    .filter((entry): entry is SheetEntry => Boolean(entry));
  if (priced.length)
    sections.push(section(lang, "budget", { entries: priced, note: TEXTS[lang].budgetNote }));

  // Sécurité et formalités : liens officiels, plus l'extrait Wikivoyage s'il existe.
  const safety = guideBlock("stay_safe", { sentences: 3, chars: 480, bullets: 4 });
  sections.push(
    section(lang, "safety", {
      blocks: safety ? [safety] : [],
      links: OFFICIAL_LINKS[lang],
      note: TEXTS[lang].safetyNote,
    }),
  );

  // Infos pratiques Wikidata (CC0).
  const facts = inputs.facts;
  if (facts) {
    const t = TEXTS[lang];
    const bullets: string[] = [];
    const population = Number(facts.population);
    if (Number.isFinite(population) && population > 0)
      bullets.push(
        `${t.population} : ${Math.round(population).toLocaleString(lang === "fr" ? "fr-FR" : "en-GB")}`,
      );
    const currency = text(facts.currency, 60);
    const code = text(facts.currency_code, 3);
    if (currency || code)
      bullets.push(
        `${t.currency} : ${[currency, code ? `(${code})` : ""].filter(Boolean).join(" ")}`,
      );
    const languages = (Array.isArray(facts.languages) ? facts.languages : [])
      .map((value: unknown) => text(value, 60))
      .filter(Boolean)
      .slice(0, 4);
    if (languages.length) bullets.push(`${t.languages} : ${languages.join(", ")}`);
    const zones = (Array.isArray(facts.timezones) ? facts.timezones : [])
      .map((value: unknown) => text(value, 60))
      .filter(Boolean)
      .slice(0, 2);
    if (zones.length) bullets.push(`${t.timezone} : ${zones.join(", ")}`);
    const website = httpsUrl(facts.official_website);
    if (bullets.length || website) {
      const sourceId = registry.add({
        id: "wikidata",
        label: `Wikidata — ${text(facts.label, 100) || inputs.area.city}${facts.wikidata_id ? ` (${text(facts.wikidata_id, 20)})` : ""}`,
        url: httpsUrl(facts.source_url),
        historyUrl: null,
        author: t.wikidata,
        license: text(facts.license, 20) || "CC0 1.0",
        licenseUrl: "https://creativecommons.org/publicdomain/zero/1.0/",
        retrievedOn: isoDay(facts.fetched_at),
        revision: null,
      });
      sections.push(
        section(lang, "practical", {
          blocks: bullets.length ? [{ heading: null, paragraphs: [], bullets, sourceId }] : [],
          links: website ? [{ label: t.website, url: website, description: null }] : [],
        }),
      );
    }
  }

  const sources = registry.list();
  const content: CitySheetContent = {
    version: CITY_SHEET_GENERATOR_VERSION,
    lang,
    city: text(inputs.area.city, 100),
    country: text(inputs.area.country, 100) || null,
    sections,
    sources,
    license: { name: CITY_SHEET_LICENSE, url: CITY_SHEET_LICENSE_URL },
    dataUpdatedOn: latest(sources.map((source) => source.retrievedOn)),
  };
  const sectionKeys = sections.map((entry) => entry.key);
  const specific = sections.filter(
    (entry) =>
      entry.key !== "safety" &&
      entry.key !== "practical" &&
      (entry.key !== "highlights" || entry.entries.length >= 3),
  );
  return {
    content,
    sectionKeys,
    publishable: sectionKeys.includes("overview") || specific.length >= 2,
  };
}

/** Empreinte stable du contenu (SHA-256), pour ne pas réécrire une fiche identique. */
export async function citySheetHash(content: CitySheetContent) {
  const bytes = new TextEncoder().encode(JSON.stringify(content));
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}
