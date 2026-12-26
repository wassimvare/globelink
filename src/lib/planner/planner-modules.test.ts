import { describe, expect, it } from "vitest";
import {
  buildAiPlusApplicationPreview,
  parseAiPlusBudgetForecasts,
  splitAiPlusProgramByDay,
} from "@/features/ai/phase7-actions";
import type { SearchCatalogRow, SearchRpcClient } from "@/lib/search/catalog-search";
import { isFreeItem, parsePlannerPreferences, themesForItem } from "./planner-input";
import {
  availableBudget,
  buildDepartureChecklist,
  buildRuleBasedPlan,
  buildRuleBasedResearch,
  loadPlannerPlaces,
  planDays,
  type PlannerTripContext,
} from "./planner.server";
import { renderSmartDay } from "./smart-day";
import { composeTripSummary } from "./trip-summary";
import { travelCostBands } from "@/lib/travel-price-estimates";

const NOW = new Date("2026-12-16T09:00:00Z");

let counter = 0;
function row(overrides: Partial<SearchCatalogRow>): SearchCatalogRow {
  counter += 1;
  return {
    id: `row-${counter}`,
    provider: "openstreetmap",
    external_id: `node/${counter}`,
    kind: "activity",
    slug: `lieu-${counter}`,
    title: `Lieu ${counter}`,
    description: "Fiche de test",
    category: "Musée",
    city: "Lisbonne",
    country: "Portugal",
    latitude: 38.71,
    longitude: -9.14,
    image_url: null,
    source_url: `https://www.openstreetmap.org/node/${counter}`,
    booking_url: null,
    price_text: null,
    opening_hours: null,
    tags: { tourism: "museum" },
    fetched_at: "2026-12-01T00:00:00Z",
    distance_km: 1,
    budget_level: null,
    quality: 0.6,
    text_rank: 0.5,
    score: 0.6,
    ...overrides,
  };
}

// Trois quartiers : Belém, Alfama, Baixa.
function lisbonRows(): SearchCatalogRow[] {
  const areas = [
    { latitude: 38.6979, longitude: -9.2063 },
    { latitude: 38.7139, longitude: -9.1294 },
    { latitude: 38.7107, longitude: -9.1366 },
  ];
  const rows: SearchCatalogRow[] = [];
  areas.forEach((area, areaIndex) => {
    for (let index = 0; index < 5; index += 1) {
      rows.push(
        row({
          title: `Visite ${areaIndex}-${index}`,
          latitude: area.latitude + index * 0.001,
          longitude: area.longitude + index * 0.001,
          category: index % 2 ? "Jardin" : "Musée",
          tags: index % 2 ? { leisure: "garden" } : { tourism: "museum", fee: "yes" },
          opening_hours: "Mo-Su 09:00-19:00",
        }),
      );
    }
    for (let index = 0; index < 3; index += 1) {
      rows.push(
        row({
          kind: "restaurant",
          title: `Restaurant ${areaIndex}-${index}`,
          category: "Restaurant",
          latitude: area.latitude + 0.0005 * index,
          longitude: area.longitude - 0.0005 * index,
          tags: { amenity: "restaurant" },
          opening_hours: "Mo-Su 12:00-23:00",
        }),
      );
    }
  });
  rows.push(
    row({
      kind: "hotel",
      title: "Hotel Baixa",
      category: "Hôtel",
      tags: { tourism: "hotel", wheelchair: "yes" },
      ...areas[2],
    }),
  );
  rows.push(
    row({ kind: "activity", title: "Bar da Esquina", category: "Bar", tags: { amenity: "bar" } }),
  );
  return rows;
}

function fakeClient(rows = lisbonRows()) {
  const calls: Array<Record<string, unknown>> = [];
  const client: SearchRpcClient = {
    rpc: async (_fn, args) => {
      calls.push(args);
      const kinds = (args.p_kinds as string[] | null) ?? null;
      const data = rows.filter((item) => !kinds || kinds.includes(item.kind));
      return { data: data.slice(0, Number(args.p_limit ?? 100)), error: null };
    },
  };
  return { client, calls };
}

const trip: PlannerTripContext = {
  city: "Lisbonne",
  country: "Portugal",
  startsOn: "2027-04-12",
  endsOn: "2027-04-14",
  travelers: 2,
  budget: 1500,
  spent: 200,
  existingForecasts: [
    { day: "2027-04-12", amount: 150 },
    { day: "2027-04-20", amount: 100 },
  ],
  entryTitles: ["Visite 0-0"],
  hotelTitle: null,
};

describe("préférences du planificateur", () => {
  it("lit le rythme, les centres d'intérêt et les contraintes", () => {
    const calm = parsePlannerPreferences("3 jours calmes à Lisbonne en famille, pas cher", [
      "Musées",
    ]);
    expect(calm.pace).toBe("calme");
    expect(calm.children).toBe(true);
    expect(calm.interests).toContain("culture");
    expect(calm.budgetPreference).toBe("low");

    const intense = parsePlannerPreferences("programme intense en fauteuil roulant", ["Randonnée"]);
    expect(intense.pace).toBe("intense");
    expect(intense.wheelchair).toBe(true);
    expect(intense.interests).toContain("nature");
    expect(parsePlannerPreferences("un week-end").pace).toBe("normal");
  });

  it("classe les lieux par thème et repère la gratuité", () => {
    expect(themesForItem({ kind: "activity", category: "Musée", tags: {} })).toContain("culture");
    expect(
      themesForItem({ kind: "activity", category: null, tags: { leisure: "park" } }),
    ).toContain("nature");
    expect(isFreeItem({ tags: { leisure: "garden" } })).toBe(true);
    expect(isFreeItem({ tags: { leisure: "garden", fee: "yes" } })).toBe(false);
    expect(isFreeItem({ tags: { tourism: "museum" } })).toBe(false);
  });
});

describe("planificateur côté serveur", () => {
  it("charge activités, restaurants et hôtels, sans les offres", async () => {
    const { client, calls } = fakeClient([...lisbonRows(), row({ kind: "deal", title: "Offre" })]);
    const places = await loadPlannerPlaces(
      client,
      { city: "Lisbonne", latitude: 38.72, longitude: -9.14 },
      { wheelchair: false, now: NOW },
    );
    expect(calls).toHaveLength(3);
    expect(calls.every((call) => call.p_radius_km === 15)).toBe(true);
    expect(places.some((place) => place.title === "Offre")).toBe(false);
    expect(places.find((place) => place.title === "Bar da Esquina")?.adultOnly).toBe(true);
  });

  it("calcule les jours et l'enveloppe disponible", () => {
    expect(planDays("", trip, null, NOW)).toEqual({
      days: ["2027-04-12", "2027-04-13", "2027-04-14"],
      datesFromTrip: true,
    });
    expect(planDays("5 jours à Rome", null, null, NOW).days).toEqual([
      "2026-12-17",
      "2026-12-18",
      "2026-12-19",
      "2026-12-20",
      "2026-12-21",
    ]);
    expect(planDays("", trip, "2027-04-13", NOW).days).toEqual(["2027-04-13"]);
    // 1500 − 200 dépensés − 100 prévus hors des jours replanifiés.
    expect(availableBudget(trip, ["2027-04-12", "2027-04-13", "2027-04-14"])).toBe(1200);
    expect(availableBudget({ ...trip, budget: null }, [])).toBeNull();
  });

  it("génère un voyage de 3 jours applicable au carnet, sans clé d'IA", async () => {
    const previous = { ...process.env };
    delete process.env.AI_PROVIDER_ENABLED;
    delete process.env.GEMINI_API_KEY;
    try {
      const { client } = fakeClient();
      const result = await buildRuleBasedPlan(client, {
        query: "Organise mon voyage",
        trip,
        requestedDay: null,
        now: NOW,
      });
      expect(result.plan?.days).toHaveLength(3);
      expect(result.answer).toContain("## Recommandation GlobeLink+");
      expect(result.answer).toContain("sans IA générative");
      expect(result.answer).not.toContain("Visite 0-0"); // déjà au carnet
      expect(result.sources.length).toBeGreaterThan(0);
      expect(result.sources.every((source) => source.snippet.includes("ODbL"))).toBe(true);

      const days = splitAiPlusProgramByDay(result.answer);
      expect(days.map((day) => day.day)).toEqual(["2027-04-12", "2027-04-13", "2027-04-14"]);
      const forecasts = parseAiPlusBudgetForecasts(result.answer);
      expect(forecasts.length).toBeGreaterThan(0);
      const preview = buildAiPlusApplicationPreview(result.answer);
      expect(preview.actionable).toBe(true);
      expect(preview.dayCount).toBe(3);
    } finally {
      process.env = previous;
    }
  });

  it("demande une destination si rien n'est connu", async () => {
    const { client, calls } = fakeClient();
    const result = await buildRuleBasedPlan(client, {
      query: "fais-moi un programme",
      trip: null,
      requestedDay: null,
      now: NOW,
    });
    expect(result.plan).toBeNull();
    expect(result.answer).toMatch(/Indique une destination/);
    expect(calls).toHaveLength(0);
  });

  it("signale l'absence de dates et commence demain", async () => {
    const { client } = fakeClient();
    const result = await buildRuleBasedPlan(client, {
      query: "2 jours à Lisbonne",
      trip: null,
      requestedDay: null,
      now: NOW,
    });
    expect(result.plan?.days.map((day) => day.day)).toEqual(["2026-12-17", "2026-12-18"]);
    expect(result.answer).toContain("Aucune date n'est enregistrée");
  });

  it("compare des options du catalogue avec leur source", async () => {
    const { client } = fakeClient();
    const result = await buildRuleBasedResearch(client, {
      query: "compare les musées",
      trip,
      compare: true,
      now: NOW,
    });
    expect(result.answer).toContain("## Comparaison");
    expect(result.answer).toContain("### Option A");
    expect(result.answer).toContain("Aucun prix réel n'est comparé");
  });

  it("produit une fiche Avant de partir sans affirmer de règle", () => {
    const result = buildDepartureChecklist(trip);
    expect(result.answer).toContain("## Avant de partir");
    expect(result.answer).toContain("Lisbonne, Portugal");
    expect(result.answer).toContain("À confirmer");
    expect(result.sources.map((source) => source.url)).toContain(
      "https://www.who.int/health-topics/travel-and-health",
    );
  });
});

describe("résumé de fin de voyage et journée intelligente", () => {
  it("compose un résumé à partir du carnet uniquement", () => {
    const summary = composeTripSummary({
      trip: { title: "Printemps à **Lisbonne**", city: "Lisbonne", country: "Portugal" },
      stats: {
        distance_km: 42,
        countries_count: 1,
        entries_count: 6,
        days_count: 3,
        photos_count: 12,
        expenses_total: 480.4,
        activities_count: 3,
        restaurants_count: 2,
        hotels_count: 1,
      },
      entries: [
        { title: "Tram 28", kind: "activity", rating: 5 },
        { title: "Time Out Market", kind: "restaurant", rating: 4 },
        { title: "Musée fermé", kind: "activity", rating: 2 },
      ],
      moods: [{ headline: "Coucher de soleil à Graça" }],
    });
    expect(summary).toContain("3 journées à Lisbonne, Portugal");
    expect(summary).toContain("3 activités, 2 restaurants et 1 hébergement");
    expect(summary).toContain("Tram 28 et Time Out Market");
    expect(summary).not.toContain("Musée fermé");
    expect(summary).toContain("480 € de dépenses enregistrées");
    expect(summary).toContain("« Coucher de soleil à Graça »");
    expect(summary).toContain("sans IA");
    expect(summary).not.toContain("**Lisbonne**");
  });

  it("organise une journée avec météo, événements et plan B", async () => {
    const { client } = fakeClient();
    const places = await loadPlannerPlaces(
      client,
      { city: "Lisbonne", latitude: null, longitude: null },
      { wheelchair: false, now: NOW },
    );
    const { planTrip } = await import("./trip-planner");
    const request = {
      city: "Lisbonne",
      days: ["2027-04-13"],
      travelers: 2,
      budget: null,
      pace: "normal" as const,
      interests: [],
      keywords: [],
      wheelchair: false,
      children: false,
      budgetPreference: null,
      avoidTitles: [],
      existingHotel: null,
      arrivalDay: null,
      departureDay: null,
      costs: travelCostBands({ city: "Lisbonne", country: "Portugal", travelers: 2 }),
    };
    const markdown = renderSmartDay(planTrip(places, request), request, {
      weather: { label: "Averses", temperatureC: 14, precipitationProbability: 70 },
      events: [
        { name: "Concert de fado", date: "2027-04-13", time: "21:00", venue: "Alfama", url: null },
      ],
      matches: [],
    });
    for (const heading of ["## 🌅 Matin", "## ☀️ Après-midi", "## 🌙 Soir", "## 🔁 Plan B"])
      expect(markdown).toContain(heading);
    expect(markdown).toContain("Concert de fado");
    expect(markdown).toMatch(/Averses/);
  });
});

describe("photos libres dans le planificateur", () => {
  it("joint la photo stockée et son crédit, et rien pour une photo non stockée", async () => {
    const { toPlannerPlace } = await import("./planner-input");
    const { rowToHit } = await import("@/lib/search/catalog-search");
    const cached = rowToHit(
      row({
        tags: {
          tourism: "museum",
          catalog_image_status: "cached",
          catalog_image_storage_path: "openstreetmap/node/9/photo.jpg",
          catalog_image_source: "wikimedia-commons",
          catalog_image_source_url: "https://commons.wikimedia.org/wiki/File:Musee.jpg",
          catalog_image_license: "CC BY-SA 4.0",
          catalog_image_attribution: "Jane Doe",
        },
      }),
      NOW,
    );
    const place = toPlannerPlace(cached);
    expect(place?.photo).toMatchObject({
      source: "Wikimedia Commons",
      author: "Jane Doe",
      license: "CC BY-SA 4.0",
      sourceUrl: "https://commons.wikimedia.org/wiki/File:Musee.jpg",
    });
    expect(place?.photo?.url).toContain("/catalog-media/openstreetmap/node/9/photo.jpg");

    const unlicensed = rowToHit(
      row({
        tags: {
          tourism: "museum",
          catalog_image_status: "cached",
          catalog_image_storage_path: "openstreetmap/node/10/photo.jpg",
          catalog_image_source: "wikimedia-commons",
          catalog_image_source_url: "https://commons.wikimedia.org/wiki/File:X.jpg",
          catalog_image_license: "CC BY-NC 4.0",
        },
      }),
      NOW,
    );
    expect(toPlannerPlace(unlicensed)?.photo).toBeNull();
    expect(toPlannerPlace(rowToHit(row({}), NOW))?.photo).toBeNull();
  });
});
