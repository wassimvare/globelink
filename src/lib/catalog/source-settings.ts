// Validation des réglages des sources ouvertes (Administration > Catalogue web).
// Module pur, partagé par les fonctions serveur et les tests.

export const OPEN_SOURCES = [
  "openstreetmap",
  "wikivoyage",
  "wikidata",
  "met_norway",
  "tourism_rss",
  "datatourisme",
] as const;
export type OpenSourceName = (typeof OPEN_SOURCES)[number];

/** Plafonds par passage, identiques à ceux de la fonction de collecte. */
export const SOURCE_QUOTA_LIMITS: Record<OpenSourceName, number> = {
  openstreetmap: 6,
  wikivoyage: 4,
  wikidata: 4,
  met_norway: 0,
  tourism_rss: 10,
  datatourisme: 4,
};

export const SOURCE_INFO: Record<
  OpenSourceName,
  { label: string; license: string; licenseUrl: string; description: string; quotaLabel: string }
> = {
  openstreetmap: {
    label: "OpenStreetMap (Overpass)",
    license: "ODbL 1.0",
    licenseUrl: "https://www.openstreetmap.org/copyright",
    description: "Lieux, horaires, accessibilité, site web, cuisine.",
    quotaLabel: "zones par passage",
  },
  wikivoyage: {
    label: "Wikivoyage (fr, en)",
    license: "CC BY-SA 4.0",
    licenseUrl: "https://creativecommons.org/licenses/by-sa/4.0/",
    description: "Voir, Faire, Manger, Se loger, Aller, Circuler.",
    quotaLabel: "zones par passage",
  },
  wikidata: {
    label: "Wikidata",
    license: "CC0 1.0",
    licenseUrl: "https://creativecommons.org/publicdomain/zero/1.0/",
    description:
      "Fiches des villes et des monuments (population, monnaie, langue, fuseau, site officiel).",
    quotaLabel: "zones par passage",
  },
  met_norway: {
    label: "Météo MET Norway",
    license: "CC BY 4.0 / NLOD 2.0",
    licenseUrl: "https://api.met.no/doc/License",
    description:
      "Prévisions à la demande (9 jours), avec cache de 3 h au moins. Aucune collecte de masse.",
    quotaLabel: "à la demande",
  },
  tourism_rss: {
    label: "Flux RSS d'offices de tourisme",
    license: "Licence propre à chaque flux",
    licenseUrl: "",
    description: "Optionnel. Fiches marquées « à vérifier ».",
    quotaLabel: "flux par passage",
  },
  datatourisme: {
    label: "DATAtourisme (France)",
    license: "Licence Ouverte 2.0",
    licenseUrl: "https://www.etalab.gouv.fr/licence-ouverte-open-licence/",
    description:
      "Activités, visites, sites culturels et naturels, événements à venir. Clé gratuite à ranger dans le coffre du Raspberry.",
    quotaLabel: "zones françaises par passage",
  },
};

export const DATATOURISME_KEY_URL = "https://www.datatourisme.fr/utiliser-les-donnees";

export const MET_TERMS_URL = "https://api.met.no/doc/TermsOfService";

export type SourceUpdate = {
  source: OpenSourceName;
  enabled: boolean;
  perRunQuota: number;
  contact: string | null;
  languages: Array<"fr" | "en"> | null;
  acceptTerms: boolean;
  /** DATAtourisme : copier les photos aux droits ouverts dans le stockage. */
  storePhotos: boolean | null;
};

const CONTACT_PATTERN = /^(https:\/\/[^\s<>"]{4,200}|[^\s@<>"]{1,64}@[^\s@<>"]{3,190})$/;

export function validateSourceUpdate(raw: unknown): SourceUpdate {
  const input = (raw ?? {}) as Record<string, unknown>;
  const source = String(input.source ?? "") as OpenSourceName;
  if (!OPEN_SOURCES.includes(source)) throw new Error("Source inconnue");
  const limit = SOURCE_QUOTA_LIMITS[source];
  const perRunQuota = Math.max(0, Math.min(limit, Math.trunc(Number(input.perRunQuota ?? 0)) || 0));
  const contactText = String(input.contact ?? "").trim();
  if (contactText && !CONTACT_PATTERN.test(contactText))
    throw new Error("Contact invalide : adresse e-mail ou lien https://");
  const languages = Array.isArray(input.languages)
    ? Array.from(
        new Set(
          input.languages.filter((lang): lang is "fr" | "en" => lang === "fr" || lang === "en"),
        ),
      )
    : null;
  const update: SourceUpdate = {
    source,
    enabled: input.enabled === true,
    perRunQuota,
    contact: contactText || null,
    languages: source === "wikivoyage" ? (languages?.length ? languages : ["fr", "en"]) : null,
    acceptTerms: input.acceptTerms === true,
    storePhotos: source === "datatourisme" ? input.storePhotos === true : null,
  };
  if (source === "met_norway" && update.enabled) {
    if (!update.acceptTerms)
      throw new Error("Lisez et acceptez les conditions de MET Norway avant d'activer la météo.");
    if (!update.contact)
      throw new Error("MET Norway exige un contact (e-mail ou site) dans le User-Agent.");
  }
  return update;
}

export type RssFeedInput = {
  id?: string;
  url: string;
  title: string;
  author: string | null;
  license: string;
  licenseUrl: string | null;
  areaId: string | null;
  enabled: boolean;
};

const UUID = /^[0-9a-f-]{36}$/i;

function httpsUrl(value: unknown, field: string) {
  const text = String(value ?? "").trim();
  if (!text) return null;
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    throw new Error(`${field} invalide`);
  }
  if (url.protocol !== "https:") throw new Error(`${field} : HTTPS obligatoire`);
  if (url.username || url.password) throw new Error(`${field} invalide`);
  return url.toString().slice(0, 1000);
}

export function validateRssFeed(raw: unknown): RssFeedInput {
  const input = (raw ?? {}) as Record<string, unknown>;
  const id = input.id ? String(input.id) : undefined;
  if (id && !UUID.test(id)) throw new Error("Flux invalide");
  const url = httpsUrl(input.url, "Adresse du flux");
  if (!url) throw new Error("Adresse du flux requise");
  const title = String(input.title ?? "")
    .trim()
    .slice(0, 120);
  if (title.length < 2) throw new Error("Titre requis");
  const license = String(input.license ?? "")
    .trim()
    .slice(0, 80);
  if (license.length < 2)
    throw new Error(
      "Licence requise : n'ajoutez que des flux dont la réutilisation est autorisée.",
    );
  const areaId = input.areaId ? String(input.areaId) : null;
  if (areaId && !UUID.test(areaId)) throw new Error("Zone invalide");
  return {
    id,
    url,
    title,
    author:
      String(input.author ?? "")
        .trim()
        .slice(0, 120) || null,
    license,
    licenseUrl: httpsUrl(input.licenseUrl, "Lien de licence"),
    areaId,
    enabled: input.enabled === true,
  };
}
