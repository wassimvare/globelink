import { describe, expect, it } from "vitest";
import {
  buildAiPlusApplicationPreview,
  parseAiPlusBudgetForecasts,
  splitAiPlusProgramByDay,
} from "@/features/ai/phase7-actions";
import { parseDayProgram, parseProgramOption } from "@/features/travel/day-program";
import { renderTripPlan } from "./plan-markdown";
import {
  fitsOpeningHours,
  kMeans,
  orderByNearestNeighbour,
  planTrip,
  travelBetween,
  type PlannerPlace,
  type PlannerRequest,
} from "./trip-planner";

let counter = 0;
function place(overrides: Partial<PlannerPlace>): PlannerPlace {
  counter += 1;
  return {
    id: `p${counter}`,
    title: `Lieu ${counter}`,
    kind: "activity",
    category: "Musée",
    latitude: 38.71,
    longitude: -9.14,
    openingHours: null,
    budgetLevel: null,
    score: 0.5,
    themes: ["culture"],
    wheelchair: null,
    free: false,
    adultOnly: false,
    sourceLabel: "OpenStreetMap",
    sourceUrl: `https://www.openstreetmap.org/node/${counter}`,
    license: "ODbL 1.0",
    ...overrides,
  };
}

// Deux quartiers de Lisbonne bien séparés (Belém à l'ouest, Alfama à l'est).
const BELEM = { latitude: 38.6979, longitude: -9.2063 };
const ALFAMA = { latitude: 38.7139, longitude: -9.1294 };
const BAIXA = { latitude: 38.7107, longitude: -9.1366 };

function lisbonCatalog() {
  const near = (base: { latitude: number; longitude: number }, index: number) => ({
    latitude: base.latitude + index * 0.0015,
    longitude: base.longitude + index * 0.0012,
  });
  return [
    place({
      title: "Mosteiro dos Jerónimos",
      ...near(BELEM, 0),
      openingHours: "Tu-Su 09:30-18:00",
      score: 0.9,
    }),
    place({
      title: "Torre de Belém",
      ...near(BELEM, 1),
      category: "Monument",
      openingHours: "Tu-Su 09:30-18:00",
      score: 0.85,
    }),
    place({ title: "MAAT", ...near(BELEM, 2), openingHours: "We-Mo 10:00-19:00", score: 0.6 }),
    place({
      title: "Jardim Botânico Tropical",
      ...near(BELEM, 3),
      category: "Jardin",
      themes: ["nature"],
      free: true,
      score: 0.5,
    }),
    place({
      title: "Castelo de São Jorge",
      ...near(ALFAMA, 0),
      category: "Château",
      openingHours: "Mo-Su 09:00-21:00",
      score: 0.95,
    }),
    place({
      title: "Museu do Fado",
      ...near(ALFAMA, 1),
      openingHours: "Tu-Su 10:00-18:00",
      score: 0.7,
    }),
    place({
      title: "Miradouro de Santa Luzia",
      ...near(ALFAMA, 2),
      category: "Belvédère",
      themes: ["nature"],
      free: true,
      score: 0.65,
    }),
    place({
      title: "Sé de Lisboa",
      ...near(ALFAMA, 3),
      category: "Cathédrale",
      openingHours: "Mo-Sa 09:30-19:00",
      score: 0.6,
    }),
    place({
      title: "Praça do Comércio",
      ...near(BAIXA, 0),
      category: "Place",
      free: true,
      score: 0.8,
    }),
    place({
      title: "Elevador de Santa Justa",
      ...near(BAIXA, 1),
      category: "Monument",
      score: 0.55,
    }),
    place({
      title: "Museu de Design",
      ...near(BAIXA, 2),
      openingHours: "Tu-Su 10:00-18:00",
      score: 0.5,
    }),
    place({
      title: "Bar da Esquina",
      ...near(BAIXA, 3),
      category: "Bar",
      adultOnly: true,
      score: 0.9,
    }),
    ...Array.from({ length: 12 }, (_, index) =>
      place({
        title: `Restaurante ${index + 1}`,
        kind: "restaurant",
        category: "Restaurant",
        themes: [],
        openingHours: index % 4 === 0 ? "Mo-Su 12:00-15:00" : "Mo-Su 12:00-23:00",
        budgetLevel: index === 0 ? 3 : 1,
        ...near([BELEM, ALFAMA, BAIXA][index % 3], index / 3),
      }),
    ),
    place({
      title: "Hotel Baixa",
      kind: "hotel",
      category: "Hôtel",
      themes: [],
      ...near(BAIXA, 1),
      budgetLevel: 2,
    }),
    place({
      title: "Hostel Alfama",
      kind: "hotel",
      category: "Auberge",
      themes: [],
      ...near(ALFAMA, 1),
      budgetLevel: 1,
    }),
  ];
}

function request(overrides: Partial<PlannerRequest> = {}): PlannerRequest {
  return {
    city: "Lisbonne",
    // Lundi 21, mardi 22, mercredi 23 décembre 2026.
    days: ["2026-12-21", "2026-12-22", "2026-12-23"],
    travelers: 2,
    budget: null,
    pace: "normal",
    interests: ["culture"],
    keywords: [],
    wheelchair: false,
    children: false,
    budgetPreference: null,
    avoidTitles: [],
    existingHotel: null,
    arrivalDay: "2026-12-21",
    departureDay: "2026-12-23",
    costs: {
      hotel: [80, 160],
      meal: [15, 35],
      activity: [10, 45],
      publicActivity: [0, 10],
      localTransport: [8, 20],
      rooms: 1,
    },
    ...overrides,
  };
}

describe("outils géographiques", () => {
  it("sépare deux quartiers éloignés en deux secteurs", () => {
    const points = [
      { lat: 38.698, lng: -9.206 },
      { lat: 38.699, lng: -9.205 },
      { lat: 38.714, lng: -9.129 },
      { lat: 38.715, lng: -9.128 },
    ];
    const centroids = kMeans(points, 2);
    expect(centroids).toHaveLength(2);
    expect(Math.abs(centroids[0].lng - centroids[1].lng)).toBeGreaterThan(0.05);
  });

  it("ordonne les visites par plus proche voisin et estime les trajets", () => {
    const a = place({ latitude: 38.7, longitude: -9.2 });
    const b = place({ latitude: 38.7, longitude: -9.13 });
    const c = place({ latitude: 38.7, longitude: -9.199 });
    const ordered = orderByNearestNeighbour([b, c, a], { lat: 38.7, lng: -9.2 });
    expect(ordered.map((item) => item.id)).toEqual([a.id, c.id, b.id]);
    expect(travelBetween(a, c).mode).toBe("à pied");
    expect(travelBetween(a, b).mode).toBe("en transport");
  });

  it("vérifie les horaires d'ouverture connus et reste neutre sinon", () => {
    const museum = place({ openingHours: "Tu-Su 10:00-18:00" });
    expect(fitsOpeningHours(museum, "2026-12-21", 600, 720)).toBe(false); // lundi fermé
    expect(fitsOpeningHours(museum, "2026-12-22", 600, 720)).toBe(true);
    expect(fitsOpeningHours(museum, "2026-12-22", 1000, 1100)).toBe(false); // après 18:00
    expect(fitsOpeningHours(place({}), "2026-12-22", 600, 720)).toBeNull();
  });
});

describe("planTrip", () => {
  it("construit 3 jours sans doublon, en respectant les horaires connus", () => {
    const plan = planTrip(lisbonCatalog(), request());
    expect(plan.days).toHaveLength(3);
    const visits = plan.days.flatMap((day) => [...day.morning, ...day.afternoon]);
    const ids = visits.map((visit) => visit.place.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const day of plan.days) {
      for (const visit of [...day.morning, ...day.afternoon]) {
        expect(fitsOpeningHours(visit.place, day.day, visit.start, visit.end)).not.toBe(false);
      }
    }
    // Restaurants jamais répétés sur le séjour.
    const meals = plan.days.flatMap((day) => [
      ...(day.lunch?.options ?? []),
      ...(day.dinner?.options ?? []),
    ]);
    expect(new Set(meals.map((meal) => meal.id)).size).toBe(meals.length);
    // Arrivée sans matin, départ sans dîner ni nuit.
    expect(plan.days[0].morning).toHaveLength(0);
    expect(plan.days[0].lunch).toBeNull();
    expect(plan.days[2].dinner).toBeNull();
    expect(plan.days[2].hotelOptions).toBeNull();
  });

  it("garde chaque journée dans un même secteur", () => {
    const plan = planTrip(lisbonCatalog(), request({ arrivalDay: null, departureDay: null }));
    for (const day of plan.days) {
      const visits = [...day.morning, ...day.afternoon];
      for (let index = 1; index < visits.length; index += 1) {
        expect(visits[index].travelMinutes).toBeLessThanOrEqual(25);
      }
    }
  });

  it("insère déjeuner et dîner aux bonnes heures avec des adresses ouvertes", () => {
    const plan = planTrip(lisbonCatalog(), request({ arrivalDay: null, departureDay: null }));
    for (const day of plan.days) {
      for (const option of day.dinner?.options ?? []) {
        expect(fitsOpeningHours(option, day.day, 19 * 60 + 30, 19 * 60 + 30 + 75)).not.toBe(false);
      }
      for (const visit of day.morning) expect(visit.end).toBeLessThanOrEqual(12 * 60 + 30);
    }
  });

  it("écarte les lieux réservés aux adultes avec des enfants et ce qui est déjà au carnet", () => {
    const plan = planTrip(
      lisbonCatalog(),
      request({ children: true, avoidTitles: ["Castelo de São Jorge"] }),
    );
    const titles = plan.usedPlaces.map((item) => item.title);
    expect(titles).not.toContain("Bar da Esquina");
    expect(titles).not.toContain("Castelo de São Jorge");
  });

  it("reste dans le budget en passant à une estimation plus basse", () => {
    const generous = planTrip(lisbonCatalog(), request({ budget: null }));
    const tight = planTrip(lisbonCatalog(), request({ budget: generous.totalForecast - 50 }));
    expect(tight.budgetExceeded).toBe(false);
    expect(tight.totalForecast).toBeLessThanOrEqual(generous.totalForecast - 50);
    expect(tight.budgetLevelUsed).not.toBe("haute");
    const impossible = planTrip(lisbonCatalog(), request({ budget: 20 }));
    expect(impossible.budgetExceeded).toBe(true);
    expect(impossible.warnings.join(" ")).toMatch(/dépasse l'enveloppe/);
  });

  it("n'ajoute pas de nuit d'hôtel quand l'hébergement est déjà au carnet", () => {
    const plan = planTrip(lisbonCatalog(), request({ existingHotel: "Pensão Amor" }));
    expect(plan.days.every((day) => day.hotelOptions === null)).toBe(true);
    expect(
      plan.days.flatMap((day) => day.budget).some((row) => row.category === "Hébergement"),
    ).toBe(false);
  });

  it("privilégie l'accès en fauteuil roulant quand il est demandé", () => {
    const catalog = lisbonCatalog().map((item, index) =>
      item.kind === "activity" ? { ...item, wheelchair: index % 2 ? "yes" : "no" } : item,
    );
    const plan = planTrip(catalog, request({ wheelchair: true }));
    const visits = plan.days.flatMap((day) => [...day.morning, ...day.afternoon]);
    expect(visits.length).toBeGreaterThan(0);
    expect(visits.every((visit) => visit.place.wheelchair === "yes")).toBe(true);
  });

  it("adapte le nombre de visites au rythme", () => {
    const count = (pace: PlannerRequest["pace"]) =>
      planTrip(
        lisbonCatalog(),
        request({ pace, arrivalDay: null, departureDay: null }),
      ).days.reduce((sum, day) => sum + day.morning.length + day.afternoon.length, 0);
    expect(count("calme")).toBeLessThan(count("intense"));
  });
});

describe("format Markdown compatible avec « Appliquer au carnet »", () => {
  const req = request();
  const plan = planTrip(lisbonCatalog(), req);
  const markdown = renderTripPlan(plan, req);

  it("produit un bloc par jour et un budget par jour relus par l'aperçu", () => {
    const days = splitAiPlusProgramByDay(markdown, "2026-12-21", "2026-12-23");
    expect(days.map((day) => day.day)).toEqual(["2026-12-21", "2026-12-22", "2026-12-23"]);
    const budgets = parseAiPlusBudgetForecasts(markdown, "2026-12-21", "2026-12-23");
    expect(budgets.map((budget) => budget.day)).toEqual(["2026-12-21", "2026-12-22", "2026-12-23"]);
    const total = budgets.reduce((sum, budget) => sum + budget.total, 0);
    expect(Math.round(total)).toBe(plan.totalForecast);
    const preview = buildAiPlusApplicationPreview(markdown, "2026-12-21", "2026-12-23");
    expect(preview.actionable).toBe(true);
    expect(preview.dayCount).toBe(3);
  });

  it("expose les créneaux et des options sélectionnables dans le carnet", () => {
    const [, middle] = splitAiPlusProgramByDay(markdown, "2026-12-21", "2026-12-23");
    const sections = parseDayProgram(middle.notes);
    const keys = sections.map((section) => section.key);
    expect(keys).toEqual(
      expect.arrayContaining(["morning", "lunch", "afternoon", "dinner", "hotel"]),
    );
    const lunch = sections.find((section) => section.key === "lunch");
    expect(parseProgramOption(lunch?.items[0] ?? "")?.label).toBe("Option A");
  });

  it("cite les sources et licences, et rappelle que rien n'est garanti", () => {
    expect(markdown).toContain("## Sources");
    expect(markdown).toContain("OpenStreetMap · ODbL 1.0");
    expect(markdown).toMatch(/indicatifs/);
    expect(markdown).toContain("sans IA générative");
    expect(markdown).not.toMatch(/garanti(?!s? )/i);
  });
});
