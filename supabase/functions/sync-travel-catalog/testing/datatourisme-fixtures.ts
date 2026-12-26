// Extrait simulé de l'API DATAtourisme v1, partagé par les tests.
import type { Area } from "../connectors/shared.ts";

export const LYON: Area = {
  id: "area-lyon",
  city: "Lyon",
  country: "France",
  country_code: "FR",
  iata_code: "LYS",
  latitude: 45.764,
  longitude: 4.8357,
  radius_m: 8000,
};

export function media(
  isCoveredBy: string | null,
  credits: string | null,
  extra: Record<string, unknown> = {},
) {
  return [
    {
      hasAnnotation: [
        {
          ...(isCoveredBy ? { isCoveredBy } : {}),
          ...(credits ? { credits } : {}),
          ...extra,
        },
      ],
      hasRelatedResource: [
        {
          locator: "https://static.example-tourisme.fr/photos/visite.jpg",
          width: 1600,
          height: 1067,
          hasMimeType: [{ label: "image/jpeg" }],
        },
      ],
    },
  ];
}

/** Extrait de réponse simulée de l'API DATAtourisme v1 (/placeOfInterest). */
export const PLACES = {
  objects: [
    {
      uuid: "11111111-aaaa-4bbb-8ccc-000000000001",
      uri: "https://data.datatourisme.fr/13/11111111-aaaa-4bbb-8ccc-000000000001",
      label: { fr: "Visite guidée des traboules", en: "Traboules guided tour" },
      type: ["PlaceOfInterest", "CulturalSite", "PointOfInterest"],
      isLocatedAt: [
        {
          geo: { latitude: 45.7625, longitude: 4.8272 },
          address: [{ streetAddress: "2 place Saint-Jean", addressLocality: "Lyon" }],
          textOpeningHoursSpecification: "Tous les jours 10h-18h",
        },
      ],
      hasDescription: [{ shortDescription: { fr: "Les passages secrets du Vieux Lyon." } }],
      hasMainRepresentation: media("Licence Ouverte Etalab", "Office de tourisme / J. Martin"),
      hasContact: [{ homepage: "www.visiterlyon.com" }],
      hasBeenPublishedBy: [{ legalName: "ONLYLYON Tourisme" }],
      lastUpdate: "2026-12-01",
    },
    {
      uuid: "11111111-aaaa-4bbb-8ccc-000000000002",
      uri: "https://data.datatourisme.fr/13/11111111-aaaa-4bbb-8ccc-000000000002",
      label: { fr: "Musée Miniature et Cinéma" },
      type: ["PlaceOfInterest", "CulturalSite", "Museum"],
      isLocatedAt: [{ geo: { latitude: 45.7618, longitude: 4.8279 } }],
      hasMainRepresentation: media("© Musée - tous droits réservés", "Musée"),
    },
    {
      uuid: "11111111-aaaa-4bbb-8ccc-000000000003",
      uri: "https://data.datatourisme.fr/13/11111111-aaaa-4bbb-8ccc-000000000003",
      label: { fr: "Musée des Beaux-Arts de Lyon" },
      type: ["PlaceOfInterest", "CulturalSite", "Museum"],
      isLocatedAt: [{ geo: { latitude: 45.76695, longitude: 4.83355 } }],
      hasDescription: [{ description: { fr: "Un des plus grands musées d'Europe." } }],
      hasMainRepresentation: media("CC BY-SA 4.0", "Musée des Beaux-Arts"),
    },
    {
      uuid: "11111111-aaaa-4bbb-8ccc-000000000004",
      label: { fr: "Hôtel du Parc" },
      type: ["PlaceOfInterest", "Accommodation", "Hotel"],
      isLocatedAt: [{ geo: { latitude: 45.77, longitude: 4.85 } }],
    },
  ],
  meta: { total: 4, page: 1, page_size: 100, total_pages: 1, next: null, previous: null },
};

export const EVENTS = {
  objects: [
    {
      uuid: "22222222-aaaa-4bbb-8ccc-000000000001",
      uri: "https://data.datatourisme.fr/13/22222222-aaaa-4bbb-8ccc-000000000001",
      label: { fr: "Fête des Lumières (édition passée)" },
      type: ["EntertainmentAndEvent", "CulturalEvent"],
      isLocatedAt: [{ geo: { latitude: 45.764, longitude: 4.8357 } }],
      takesPlaceAt: [{ startDate: "2026-12-05", endDate: "2026-12-08" }],
    },
    {
      uuid: "22222222-aaaa-4bbb-8ccc-000000000002",
      uri: "https://data.datatourisme.fr/13/22222222-aaaa-4bbb-8ccc-000000000002",
      label: { fr: "Marché de Noël" },
      type: ["EntertainmentAndEvent", "Market"],
      isLocatedAt: [{ geo: { latitude: 45.7578, longitude: 4.832 } }],
      takesPlaceAt: [
        { startDate: "2026-11-27", endDate: "2026-12-24" },
        { startDate: "2026-12-26", endDate: "2026-12-31" },
      ],
    },
  ],
  meta: { total: 2, page: 1, page_size: 100, total_pages: 1, next: null, previous: null },
};
