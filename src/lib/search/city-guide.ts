// Infos pratiques d'une ville (RPC get_area_guide) : fiche Wikidata (CC0) et
// guides « Aller » / « Circuler » de Wikivoyage (CC BY-SA 4.0), avec leurs
// liens d'origine. Les données sont nettoyées avant de quitter le serveur.

import { safeHttpsUrl } from "./source-attribution";

export type CityGuideSection = {
  lang: "fr" | "en";
  section: "get_in" | "get_around";
  heading: string;
  body: string;
  sourceUrl: string | null;
  historyUrl: string | null;
  authors: string;
  license: string;
  licenseUrl: string | null;
};

export type CityGuide = {
  city: string;
  country: string;
  facts: {
    population: number | null;
    currency: string | null;
    currencyCode: string | null;
    languages: string[];
    timezones: string[];
    officialWebsite: string | null;
    sourceUrl: string | null;
    license: string;
  } | null;
  guides: CityGuideSection[];
};

function text(value: unknown, max: number) {
  return typeof value === "string" ? value.trim().slice(0, max) : "";
}

function strings(value: unknown, max: number) {
  return Array.isArray(value)
    ? value
        .map((item) => text(item, 80))
        .filter(Boolean)
        .slice(0, max)
    : [];
}

export function parseCityGuide(raw: unknown, preferredLang: "fr" | "en" = "fr"): CityGuide | null {
  if (!raw || typeof raw !== "object") return null;
  const input = raw as Record<string, any>;
  const city = text(input.city, 100);
  if (!city) return null;
  const facts = input.facts && typeof input.facts === "object" ? input.facts : null;
  const all: CityGuideSection[] = (Array.isArray(input.guides) ? input.guides : [])
    // Seulement « Aller » et « Circuler » : les autres rubriques servent aux fiches villes.
    .filter(
      (guide: Record<string, unknown>) =>
        guide?.section === "get_in" || guide?.section === "get_around",
    )
    .map((guide: Record<string, unknown>) => ({
      lang: guide.lang === "en" ? ("en" as const) : ("fr" as const),
      section: guide.section === "get_around" ? ("get_around" as const) : ("get_in" as const),
      heading: text(guide.heading, 80),
      body: text(guide.body, 1600),
      sourceUrl: safeHttpsUrl(guide.source_url),
      historyUrl: safeHttpsUrl(guide.history_url),
      authors: text(guide.authors, 120) || "Contributeurs Wikivoyage",
      license: text(guide.license, 40) || "CC BY-SA 4.0",
      licenseUrl: safeHttpsUrl(guide.license_url),
    }))
    .filter((guide: CityGuideSection) => guide.body.length >= 40);
  // Une seule langue par section : celle de l'utilisateur, sinon l'autre.
  const guides = (["get_in", "get_around"] as const)
    .map(
      (section) =>
        all.find((guide) => guide.section === section && guide.lang === preferredLang) ??
        all.find((guide) => guide.section === section),
    )
    .filter((guide): guide is CityGuideSection => Boolean(guide));
  const population = Number(facts?.population);
  return {
    city,
    country: text(input.country, 100),
    facts: facts
      ? {
          population: Number.isFinite(population) && population > 0 ? population : null,
          currency: text(facts.currency, 60) || null,
          currencyCode: text(facts.currency_code, 3) || null,
          languages: strings(facts.languages, 4),
          timezones: strings(facts.timezones, 3),
          officialWebsite: safeHttpsUrl(facts.official_website),
          sourceUrl: safeHttpsUrl(facts.source_url),
          license: text(facts.license, 20) || "CC0 1.0",
        }
      : null,
    guides,
  };
}

function mdLink(label: string, url: string | null) {
  const clean = label.replace(/[[\]*_`]/g, "");
  return url ? `[${clean}](${url.replace(/[()\s]/g, encodeURIComponent)})` : clean;
}

/** Résumé Markdown court (réponse en flux de /api/chat), sources comprises. */
export function cityGuideMarkdown(guide: CityGuide | null) {
  if (!guide || (!guide.facts && !guide.guides.length)) return "";
  const lines = [`**Infos pratiques — ${guide.city.replace(/[[\]*_`]/g, "")}**`];
  if (guide.facts) {
    const facts = [
      guide.facts.currencyCode || guide.facts.currency
        ? `monnaie ${guide.facts.currencyCode ?? guide.facts.currency}`
        : null,
      guide.facts.languages.length ? `langue ${guide.facts.languages.join(", ")}` : null,
      guide.facts.timezones.length ? `fuseau ${guide.facts.timezones[0]}` : null,
      guide.facts.officialWebsite ? mdLink("site officiel", guide.facts.officialWebsite) : null,
    ].filter(Boolean);
    if (facts.length)
      lines.push(
        `- ${facts.join(" · ")} (${mdLink("Wikidata", guide.facts.sourceUrl)}, ${guide.facts.license})`,
      );
  }
  for (const section of guide.guides) {
    const excerpt = section.body.split("\n")[0].slice(0, 220);
    lines.push(
      `- ${section.heading} : ${excerpt}${excerpt.length < section.body.length ? " …" : ""} (${mdLink("Wikivoyage", section.sourceUrl)}, ${mdLink(section.authors, section.historyUrl)}, ${section.license})`,
    );
  }
  return lines.join("\n");
}
