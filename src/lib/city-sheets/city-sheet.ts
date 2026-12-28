// Fiches villes côté application : types, validation des données reçues de
// la RPC get_city_sheet et lecture. Les fiches sont préparées chaque nuit par
// sync-travel-catalog (mode city-sheets) à partir de sources ouvertes ; ce
// n'est pas une IA. Tout texte et tout lien sont revérifiés avant affichage.

export type CitySheetLang = "fr" | "en";

export const CITY_SHEET_SECTION_KEYS = [
  "overview",
  "when_to_go",
  "getting_around",
  "districts",
  "highlights",
  "eat",
  "sleep",
  "budget",
  "safety",
  "practical",
] as const;
export type CitySheetSectionKey = (typeof CITY_SHEET_SECTION_KEYS)[number];

export type CitySheetSource = {
  id: string;
  label: string;
  url: string | null;
  historyUrl: string | null;
  author: string;
  license: string;
  licenseUrl: string | null;
  retrievedOn: string | null;
};

export type CitySheetBlock = {
  heading: string | null;
  paragraphs: string[];
  bullets: string[];
  sourceId: string;
};

export type CitySheetEntry = {
  title: string;
  text: string | null;
  detail: string | null;
  slug: string | null;
  date: string | null;
  sourceId: string;
  item: {
    id: string;
    kind: string;
    title: string;
    image_url: string | null;
    /** Seulement des valeurs simples : la fiche passe du serveur au navigateur. */
    tags: Record<string, string | number | boolean>;
  } | null;
};

export type CitySheetSection = {
  key: CitySheetSectionKey;
  title: string;
  blocks: CitySheetBlock[];
  entries: CitySheetEntry[];
  links: Array<{ label: string; url: string; description: string | null }>;
  note: string | null;
};

export type CitySheet = {
  slug: string;
  lang: CitySheetLang;
  city: string;
  country: string | null;
  sections: CitySheetSection[];
  sources: CitySheetSource[];
  license: { name: string; url: string };
  generatedAt: string | null;
  dataUpdatedOn: string | null;
};

export const CITY_SHEET_LABEL = "Fiche GlobeLink";
export const CITY_SHEET_DISCLAIMER =
  "Fiche préparée automatiquement à partir de sources ouvertes (Wikivoyage, Wikidata, OpenStreetMap), sans IA. Chaque information garde sa source ; vérifiez prix, horaires et formalités avant de partir.";

function str(value: unknown, max: number) {
  return typeof value === "string" ? value.replace(/\s+/g, " ").trim().slice(0, max) : "";
}

function maybe(value: unknown, max: number) {
  return str(value, max) || null;
}

function strings(value: unknown, max: number, count: number) {
  return Array.isArray(value)
    ? value
        .map((entry) => str(entry, max))
        .filter(Boolean)
        .slice(0, count)
    : [];
}

export function httpsLink(value: unknown) {
  const raw = str(value, 1000);
  if (!raw) return null;
  try {
    const url = new URL(raw);
    return url.protocol === "https:" && !url.username && !url.password ? url.toString() : null;
  } catch {
    return null;
  }
}

function day(value: unknown) {
  return str(value, 40).match(/^\d{4}-\d{2}-\d{2}/)?.[0] ?? null;
}

function simpleTags(value: unknown) {
  const tags: Record<string, string | number | boolean> = {};
  for (const [key, entry] of Object.entries(record(value)))
    if (typeof entry === "string" || typeof entry === "number" || typeof entry === "boolean")
      tags[key.slice(0, 60)] = typeof entry === "string" ? entry.slice(0, 500) : entry;
  return tags;
}

function record(value: unknown): Record<string, any> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, any>)
    : {};
}

const SLUG = /^[a-z0-9]+(-[a-z0-9]+)*$/;

/** Valide une fiche venant de la base ; null si elle est inutilisable. */
export function parseCitySheet(raw: unknown): CitySheet | null {
  const row = record(raw);
  const content = record(row.content);
  const slug = str(row.slug, 120);
  const city = str(row.city ?? content.city, 100);
  if (!SLUG.test(slug) || !city) return null;
  const sources: CitySheetSource[] = (Array.isArray(content.sources) ? content.sources : [])
    .map((value: unknown) => {
      const source = record(value);
      return {
        id: str(source.id, 60),
        label: str(source.label, 160),
        url: httpsLink(source.url),
        historyUrl: httpsLink(source.historyUrl),
        author: str(source.author, 120),
        license: str(source.license, 60),
        licenseUrl: httpsLink(source.licenseUrl),
        retrievedOn: day(source.retrievedOn),
      };
    })
    .filter((source: CitySheetSource) => source.id && source.label && source.license);
  const sourceIds = new Set(sources.map((source) => source.id));
  const sections: CitySheetSection[] = (Array.isArray(content.sections) ? content.sections : [])
    .map((value: unknown) => {
      const section = record(value);
      const key = section.key as CitySheetSectionKey;
      if (!CITY_SHEET_SECTION_KEYS.includes(key)) return null;
      const blocks = (Array.isArray(section.blocks) ? section.blocks : [])
        .map((blockValue: unknown) => {
          const block = record(blockValue);
          return {
            heading: maybe(block.heading, 80),
            paragraphs: strings(block.paragraphs, 700, 4),
            bullets: strings(block.bullets, 300, 10),
            sourceId: str(block.sourceId, 60),
          };
        })
        // Un texte sans source connue n'est jamais affiché.
        .filter(
          (block: CitySheetBlock) =>
            sourceIds.has(block.sourceId) && (block.paragraphs.length || block.bullets.length),
        );
      const entries = (Array.isArray(section.entries) ? section.entries : [])
        .map((entryValue: unknown) => {
          const entry = record(entryValue);
          const item = record(entry.item);
          const slugValue = str(entry.slug, 220);
          return {
            title: str(entry.title, 180),
            text: maybe(entry.text, 300),
            detail: maybe(entry.detail, 240),
            slug: /^[a-z0-9][a-z0-9-]*$/.test(slugValue) ? slugValue : null,
            date: day(entry.date),
            sourceId: str(entry.sourceId, 60),
            item: str(item.id, 80)
              ? {
                  id: str(item.id, 80),
                  kind: str(item.kind, 20) || "activity",
                  title: str(item.title, 180),
                  image_url: httpsLink(item.image_url),
                  tags: simpleTags(item.tags),
                }
              : null,
          };
        })
        .filter((entry: CitySheetEntry) => entry.title && sourceIds.has(entry.sourceId));
      const links = (Array.isArray(section.links) ? section.links : [])
        .map((linkValue: unknown) => {
          const link = record(linkValue);
          return {
            label: str(link.label, 120),
            url: httpsLink(link.url) ?? "",
            description: maybe(link.description, 200),
          };
        })
        .filter((link: { label: string; url: string }) => link.label && link.url);
      if (!blocks.length && !entries.length && !links.length) return null;
      return {
        key,
        title: str(section.title, 80),
        blocks,
        entries,
        links,
        note: maybe(section.note, 400),
      };
    })
    .filter((section: CitySheetSection | null): section is CitySheetSection => Boolean(section));
  if (!sections.length) return null;
  const license = record(content.license);
  return {
    slug,
    lang: row.lang === "en" ? "en" : "fr",
    city,
    country: maybe(row.country ?? content.country, 100),
    sections,
    sources,
    license: {
      name: str(license.name, 40) || "CC BY-SA 4.0",
      url: httpsLink(license.url) ?? "https://creativecommons.org/licenses/by-sa/4.0/deed.fr",
    },
    generatedAt: maybe(row.generated_at, 40),
    dataUpdatedOn: day(row.data_updated_on ?? content.dataUpdatedOn),
  };
}

export function citySheetSection(sheet: CitySheet | null, key: CitySheetSectionKey) {
  return sheet?.sections.find((section) => section.key === key) ?? null;
}

export type CitySheetRpcClient = {
  rpc: (
    fn: "get_city_sheet",
    args: { p_city: string; p_lang: CitySheetLang },
  ) => PromiseLike<{ data: unknown; error: { message: string } | null }>;
};

/** Fiche publiée d'une ville (nom ou slug). Sans migration ou sans fiche : null. */
export async function loadCitySheet(
  client: CitySheetRpcClient,
  city: string,
  lang: CitySheetLang = "fr",
): Promise<CitySheet | null> {
  const name = str(city, 120);
  if (name.length < 2) return null;
  try {
    const { data, error } = await client.rpc("get_city_sheet", { p_city: name, p_lang: lang });
    return error ? null : parseCitySheet(data);
  } catch {
    return null;
  }
}

/** Slug d'URL d'une ville (identique au générateur, sans homonymie). */
export function citySheetSlugFor(city: string) {
  return city
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 100);
}

export function formatSheetDate(value: string | null, lang: CitySheetLang = "fr") {
  if (!value) return null;
  const date = new Date(`${value.slice(0, 10)}T12:00:00Z`);
  if (Number.isNaN(date.getTime())) return null;
  return date.toLocaleDateString(lang === "fr" ? "fr-FR" : "en-GB", {
    day: "numeric",
    month: "long",
    year: "numeric",
    timeZone: "UTC",
  });
}
