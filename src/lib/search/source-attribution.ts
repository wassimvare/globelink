// Source, auteur et licence de chaque fiche du catalogue, affichés à côté du
// résultat. Une fiche dont la licence n'est pas connue renvoie vers sa source
// sans inventer de licence.

export type CatalogAttributionInput = {
  provider: string;
  source_url?: string | null;
  tags?: Record<string, unknown> | null;
};

export type CatalogAttribution = {
  sourceLabel: string;
  sourceUrl: string | null;
  author: string;
  /** Page listant les auteurs (historique Wikivoyage), quand elle existe. */
  authorUrl: string | null;
  license: string;
  licenseUrl: string | null;
  image: {
    /** « Wikimedia Commons » ou « DATAtourisme ». */
    source: string;
    license: string;
    licenseUrl: string | null;
    author: string | null;
    sourceUrl: string;
  } | null;
  /** Lieu OSM complété par une fiche DATAtourisme (lien, description, photo). */
  enrichedBy?: {
    label: string;
    url: string | null;
    author: string;
    license: string;
    licenseUrl: string;
  } | null;
  /** Fiche issue d'une source non vérifiée (flux RSS) : badge « À vérifier ». */
  needsVerification: boolean;
};

const ODBL_URL = "https://www.openstreetmap.org/copyright";
const CC_BY_SA_4_URL = "https://creativecommons.org/licenses/by-sa/4.0/";
const CC0_URL = "https://creativecommons.org/publicdomain/zero/1.0/";
const LICENCE_OUVERTE_URL = "https://www.etalab.gouv.fr/licence-ouverte-open-licence/";

function text(value: unknown, max = 200) {
  return typeof value === "string" ? value.replace(/\s+/g, " ").trim().slice(0, max) : "";
}

export function safeHttpsUrl(value: unknown) {
  if (typeof value !== "string" || !value) return null;
  try {
    const url = new URL(value);
    if (url.protocol !== "https:" || url.username || url.password) return null;
    return url.toString();
  } catch {
    return null;
  }
}

function imageAttribution(tags: Record<string, unknown>) {
  const sourceUrl = safeHttpsUrl(tags.catalog_image_source_url);
  const license = text(tags.catalog_image_license, 80);
  if (!sourceUrl || !license) return null;
  return {
    source: tags.catalog_image_source === "datatourisme" ? "DATAtourisme" : "Wikimedia Commons",
    license,
    licenseUrl: safeHttpsUrl(tags.catalog_image_license_url),
    author: text(tags.catalog_image_attribution, 160) || null,
    sourceUrl,
  };
}

export function catalogItemAttribution(item: CatalogAttributionInput): CatalogAttribution {
  const tags = item.tags ?? {};
  const provider = String(item.provider ?? "").toLowerCase();
  const sourceUrl = safeHttpsUrl(item.source_url);
  const image = imageAttribution(tags);
  const publisher = text(tags.datatourisme_publisher, 160);

  if (provider === "openstreetmap") {
    const datatourismeUrl = safeHttpsUrl(tags.datatourisme_uri);
    return {
      sourceLabel: "OpenStreetMap",
      sourceUrl,
      author: "Contributeurs OpenStreetMap",
      license: "ODbL 1.0",
      licenseUrl: ODBL_URL,
      image,
      authorUrl: null,
      needsVerification: false,
      enrichedBy: datatourismeUrl
        ? {
            label: "DATAtourisme",
            url: datatourismeUrl,
            author: publisher || "Producteurs DATAtourisme",
            license: "Licence Ouverte 2.0",
            licenseUrl: LICENCE_OUVERTE_URL,
          }
        : null,
    };
  }
  if (provider === "datatourisme") {
    return {
      sourceLabel: "DATAtourisme",
      sourceUrl,
      author: publisher || "Producteurs DATAtourisme",
      license: "Licence Ouverte 2.0",
      licenseUrl: LICENCE_OUVERTE_URL,
      image,
      authorUrl: null,
      needsVerification: false,
    };
  }
  if (provider === "wikivoyage") {
    const language = text(tags.wikivoyage_lang, 5) || "fr";
    return {
      sourceLabel: `Wikivoyage (${language})`,
      sourceUrl,
      author: text(tags.wikivoyage_authors, 160) || "Contributeurs Wikivoyage",
      license: "CC BY-SA 4.0",
      licenseUrl: CC_BY_SA_4_URL,
      image,
      authorUrl: safeHttpsUrl(tags.wikivoyage_history_url),
      needsVerification: false,
    };
  }
  if (provider === "wikidata") {
    return {
      sourceLabel: "Wikidata",
      sourceUrl,
      author: "Contributeurs Wikidata",
      license: "CC0 1.0",
      licenseUrl: CC0_URL,
      image,
      authorUrl: null,
      needsVerification: false,
    };
  }
  if (provider === "ticketmaster") {
    return {
      sourceLabel: "Ticketmaster",
      sourceUrl,
      author: "Ticketmaster",
      license: "Conditions d'utilisation de Ticketmaster",
      licenseUrl: null,
      image,
      authorUrl: null,
      needsVerification: false,
    };
  }
  if (provider === "tourism-rss") {
    return {
      sourceLabel: text(tags.feed_title, 120) || "Flux d'office de tourisme",
      sourceUrl,
      author: text(tags.feed_author, 120) || text(tags.feed_title, 120) || "Office de tourisme",
      license: text(tags.feed_license, 80) || "Licence de la source (à vérifier)",
      licenseUrl: safeHttpsUrl(tags.feed_license_url),
      image,
      authorUrl: null,
      needsVerification: tags.verification_status !== "verifie",
    };
  }
  if (provider === "community" || provider === "globelink") {
    return {
      sourceLabel: "Communauté GlobeLink",
      sourceUrl,
      author: "Membres GlobeLink",
      license: "Contribution GlobeLink",
      licenseUrl: null,
      image,
      authorUrl: null,
      needsVerification: false,
    };
  }
  let host = provider || "source externe";
  if (sourceUrl) host = new URL(sourceUrl).hostname.replace(/^www\./, "");
  return {
    sourceLabel: host,
    sourceUrl,
    author: host,
    license: "Licence de la source (à vérifier)",
    licenseUrl: null,
    image,
    authorUrl: null,
    needsVerification: false,
  };
}

/** Ligne courte : « OpenStreetMap · Contributeurs OpenStreetMap · ODbL 1.0 ». */
export function attributionLine(attribution: CatalogAttribution) {
  const parts = [attribution.sourceLabel];
  if (attribution.author && attribution.author !== attribution.sourceLabel)
    parts.push(attribution.author);
  parts.push(attribution.license);
  return parts.join(" · ");
}
