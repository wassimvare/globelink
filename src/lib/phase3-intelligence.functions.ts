import { createServerFn } from "@tanstack/react-start";
import {
  authenticateSupabaseRequest,
  requireSupabaseAuth,
} from "@/integrations/supabase/auth-middleware";
import type { SearchRpcClient } from "@/lib/search/catalog-search";
import { travelCostBands } from "@/lib/travel-price-estimates";
import { loadPlannerPlaces } from "@/lib/planner/planner.server";
import { parsePlannerPreferences } from "@/lib/planner/planner-input";
import { renderSmartDay } from "@/lib/planner/smart-day";
import { planTrip, type PlannerPlace, type PlannerRequest } from "@/lib/planner/trip-planner";
import { geocodeCityForServer } from "@/lib/place-geocoding.functions";
import {
  calculatePhase3Compatibility,
  weatherCodeLabel,
  type SmartMatchPreferences,
  type SmartMatchTraveler,
} from "@/lib/phase3-intelligence";

type AuthContext = Awaited<ReturnType<typeof authenticateSupabaseRequest>>;

type PlannerMode = "day" | "nearby" | "food" | "activity" | "trip";
type Pace = "relaxed" | "balanced" | "intense";

type SmartDayInput = {
  mode: PlannerMode;
  city?: string;
  country?: string;
  budget?: number;
  availableHours?: number;
  pace?: Pace;
  notes?: string;
};

type ProfileContext = {
  display_name: string | null;
  username: string;
  interests: string[] | null;
  languages: string[] | null;
  travel_style: string | null;
};

type IntentContext = {
  destination_country: string;
  destination_city: string | null;
  starts_on: string;
  ends_on: string;
  budget_eur: number | null;
  languages: string[] | null;
  interests: string[] | null;
};

type TripContext = {
  id: string;
  title: string;
  country: string;
  city: string | null;
  budget: number | null;
  starts_on: string | null;
  ends_on: string | null;
  status: string | null;
  notes: string | null;
};

type WeatherContext = {
  temperatureC: number | null;
  apparentTemperatureC: number | null;
  precipitationMm: number | null;
  precipitationProbability: number | null;
  windKmh: number | null;
  weatherCode: number | null;
  label: string;
  highC: number | null;
  lowC: number | null;
};

type TicketmasterEvent = {
  id: string;
  name: string;
  date: string | null;
  time: string | null;
  venue: string | null;
  city: string | null;
  url: string | null;
  image: string | null;
};

type SmartMatch = {
  profileId: string;
  name: string;
  avatar: string | null;
  destination: string;
  score: number;
  explanation: string;
};

function cleanText(value: unknown, max = 160) {
  return String(value ?? "")
    .normalize("NFKC")
    .replace(/[<>`{}]/g, " ")
    .replace(/[\u0000-\u001F\u007F]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, max);
}

function safeNumber(value: unknown, fallback: number, min: number, max: number) {
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.min(max, Math.max(min, parsed));
}

function calculateAge(birthDate: string | null) {
  if (!birthDate) return null;
  const birth = new Date(birthDate);
  if (Number.isNaN(birth.getTime())) return null;
  const now = new Date();
  let age = now.getFullYear() - birth.getFullYear();
  const month = now.getMonth() - birth.getMonth();
  if (month < 0 || (month === 0 && now.getDate() < birth.getDate())) age -= 1;
  return age >= 18 && age <= 100 ? age : null;
}

async function withTimeout<T>(promise: Promise<T>, timeoutMs = 8_000): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error("TIMEOUT")), timeoutMs);
  });
  try {
    return await Promise.race([promise, timeout]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

async function fetchWeather(lat: number, lng: number): Promise<WeatherContext | null> {
  try {
    const url = new URL("https://api.open-meteo.com/v1/forecast");
    url.searchParams.set("latitude", String(lat));
    url.searchParams.set("longitude", String(lng));
    url.searchParams.set(
      "current",
      "temperature_2m,apparent_temperature,precipitation,weather_code,wind_speed_10m",
    );
    url.searchParams.set(
      "daily",
      "weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max",
    );
    url.searchParams.set("forecast_days", "2");
    url.searchParams.set("timezone", "auto");

    const response = await withTimeout(fetch(url, { headers: { Accept: "application/json" } }));
    if (!response.ok) return null;
    const payload = (await response.json()) as {
      current?: {
        temperature_2m?: number;
        apparent_temperature?: number;
        precipitation?: number;
        weather_code?: number;
        wind_speed_10m?: number;
      };
      daily?: {
        temperature_2m_max?: number[];
        temperature_2m_min?: number[];
        precipitation_probability_max?: number[];
      };
    };
    const code = Number.isFinite(payload.current?.weather_code)
      ? Number(payload.current?.weather_code)
      : null;
    return {
      temperatureC: Number.isFinite(payload.current?.temperature_2m)
        ? Number(payload.current?.temperature_2m)
        : null,
      apparentTemperatureC: Number.isFinite(payload.current?.apparent_temperature)
        ? Number(payload.current?.apparent_temperature)
        : null,
      precipitationMm: Number.isFinite(payload.current?.precipitation)
        ? Number(payload.current?.precipitation)
        : null,
      precipitationProbability: Number.isFinite(payload.daily?.precipitation_probability_max?.[0])
        ? Number(payload.daily?.precipitation_probability_max?.[0])
        : null,
      windKmh: Number.isFinite(payload.current?.wind_speed_10m)
        ? Number(payload.current?.wind_speed_10m)
        : null,
      weatherCode: code,
      label: weatherCodeLabel(code),
      highC: Number.isFinite(payload.daily?.temperature_2m_max?.[0])
        ? Number(payload.daily?.temperature_2m_max?.[0])
        : null,
      lowC: Number.isFinite(payload.daily?.temperature_2m_min?.[0])
        ? Number(payload.daily?.temperature_2m_min?.[0])
        : null,
    };
  } catch {
    return null;
  }
}

async function fetchTicketmasterEvents(lat: number, lng: number): Promise<TicketmasterEvent[]> {
  const apiKey = process.env.TICKETMASTER_API_KEY?.trim();
  if (!apiKey) return [];
  try {
    const url = new URL("https://app.ticketmaster.com/discovery/v2/events.json");
    url.searchParams.set("apikey", apiKey);
    url.searchParams.set("latlong", `${lat},${lng}`);
    url.searchParams.set("radius", "35");
    url.searchParams.set("unit", "km");
    url.searchParams.set("size", "6");
    url.searchParams.set("sort", "date,asc");

    const response = await withTimeout(fetch(url, { headers: { Accept: "application/json" } }));
    if (!response.ok) return [];
    const payload = (await response.json()) as {
      _embedded?: {
        events?: Array<{
          id?: string;
          name?: string;
          url?: string;
          dates?: { start?: { localDate?: string; localTime?: string } };
          images?: Array<{ url?: string; width?: number }>;
          _embedded?: {
            venues?: Array<{ name?: string; city?: { name?: string } }>;
          };
        }>;
      };
    };
    return (payload._embedded?.events ?? []).slice(0, 6).flatMap((event) => {
      if (!event.id || !event.name) return [];
      const images = [...(event.images ?? [])].sort((a, b) => (b.width ?? 0) - (a.width ?? 0));
      const venue = event._embedded?.venues?.[0];
      return [
        {
          id: event.id,
          name: cleanText(event.name, 180),
          date: event.dates?.start?.localDate ?? null,
          time: event.dates?.start?.localTime?.slice(0, 5) ?? null,
          venue: venue?.name ? cleanText(venue.name, 140) : null,
          city: venue?.city?.name ? cleanText(venue.city.name, 100) : null,
          url: typeof event.url === "string" ? event.url : null,
          image: typeof images[0]?.url === "string" ? images[0].url : null,
        },
      ];
    });
  } catch {
    return [];
  }
}

async function loadBaseContext(context: AuthContext) {
  const today = new Date().toISOString().slice(0, 10);
  const [profileResult, intentResult, tripResult] = await Promise.all([
    context.supabase
      .from("profiles")
      .select("display_name,username,interests,languages,travel_style")
      .eq("id", context.userId)
      .maybeSingle(),
    context.supabase
      .from("travel_intents")
      .select(
        "destination_country,destination_city,starts_on,ends_on,budget_eur,languages,interests",
      )
      .eq("user_id", context.userId)
      .gte("ends_on", today)
      .order("starts_on", { ascending: true })
      .limit(1)
      .maybeSingle(),
    context.supabase
      .from("trips")
      .select("id,title,country,city,budget,starts_on,ends_on,status,notes")
      .eq("user_id", context.userId)
      .in("status", ["planned", "active"])
      .order("starts_on", { ascending: true, nullsFirst: false })
      .limit(1)
      .maybeSingle(),
  ]);

  return {
    profile: (profileResult.data ?? null) as ProfileContext | null,
    intent: (intentResult.data ?? null) as IntentContext | null,
    trip: (tripResult.data ?? null) as TripContext | null,
  };
}

function chooseLocation(
  base: Awaited<ReturnType<typeof loadBaseContext>>,
  input?: Pick<SmartDayInput, "city" | "country">,
) {
  const city =
    cleanText(input?.city, 100) ||
    cleanText(base.intent?.destination_city, 100) ||
    cleanText(base.trip?.city, 100);
  const country =
    cleanText(input?.country, 80) ||
    cleanText(base.intent?.destination_country, 80) ||
    cleanText(base.trip?.country, 80);
  return { city, country };
}

async function loadGeoContext(
  base: Awaited<ReturnType<typeof loadBaseContext>>,
  input?: Pick<SmartDayInput, "city" | "country">,
) {
  const location = chooseLocation(base, input);
  if (!location.country) return { location, geocode: null, weather: null, events: [] };
  const cityForGeocoding = location.city || location.country;
  try {
    const geocode = await geocodeCityForServer({ city: cityForGeocoding, country: location.country });
    const [weather, events] = await Promise.all([
      fetchWeather(geocode.lat, geocode.lng),
      fetchTicketmasterEvents(geocode.lat, geocode.lng),
    ]);
    return { location, geocode, weather, events };
  } catch {
    return { location, geocode: null, weather: null, events: [] };
  }
}

async function loadSmartMatches(
  context: AuthContext,
  base: Awaited<ReturnType<typeof loadBaseContext>>,
): Promise<SmartMatch[]> {
  const today = new Date().toISOString().slice(0, 10);
  const userIntent = base.intent;
  const prefs: SmartMatchPreferences = {
    destination: [userIntent?.destination_city, userIntent?.destination_country]
      .filter(Boolean)
      .join(", "),
    startsOn: userIntent?.starts_on ?? today,
    endsOn:
      userIntent?.ends_on ?? new Date(Date.now() + 30 * 86_400_000).toISOString().slice(0, 10),
    budgetEur: userIntent?.budget_eur ?? base.trip?.budget ?? null,
    languages: userIntent?.languages?.length
      ? userIntent.languages
      : (base.profile?.languages ?? []),
    interests: userIntent?.interests?.length
      ? userIntent.interests
      : (base.profile?.interests ?? []),
    ageMin: 18,
    ageMax: 99,
  };

  const { data: intents } = await context.supabase
    .from("travel_intents")
    .select(
      "user_id,destination_country,destination_city,starts_on,ends_on,budget_eur,languages,interests",
    )
    .eq("visibility", "public")
    .gte("ends_on", today)
    .neq("user_id", context.userId)
    .limit(80);
  const ids = Array.from(new Set((intents ?? []).map((row) => row.user_id)));
  if (!ids.length) return [];

  const { data: profiles } = await context.supabase
    .from("profiles")
    .select("id,username,display_name,avatar_url,birth_date,languages,interests")
    .in("id", ids)
    .eq("visibility", "public")
    .eq("status", "active");
  const profileMap = new Map((profiles ?? []).map((profile) => [profile.id, profile]));

  return (intents ?? [])
    .flatMap((intent) => {
      const profile = profileMap.get(intent.user_id);
      if (!profile) return [];
      const traveler: SmartMatchTraveler = {
        city: intent.destination_city ?? "",
        country: intent.destination_country,
        startsOn: intent.starts_on,
        endsOn: intent.ends_on,
        budgetEur: intent.budget_eur,
        languages: intent.languages?.length ? intent.languages : (profile.languages ?? []),
        interests: intent.interests?.length ? intent.interests : (profile.interests ?? []),
        age: calculateAge(profile.birth_date),
      };
      const compatibility = calculatePhase3Compatibility(traveler, prefs);
      return [
        {
          profileId: profile.id,
          name: profile.display_name ?? profile.username,
          avatar: profile.avatar_url,
          destination: [intent.destination_city, intent.destination_country].filter(Boolean).join(", "),
          score: compatibility.score,
          explanation:
            compatibility.reasons.slice(0, 2).join(" · ") || "Profil compatible avec tes préférences de voyage",
        } satisfies SmartMatch,
      ];
    })
    .sort((a, b) => b.score - a.score)
    .slice(0, 4);
}

async function loadPhase3Context(context: AuthContext, input?: SmartDayInput) {
  const base = await loadBaseContext(context);
  const [geo, matches] = await Promise.all([
    loadGeoContext(base, input),
    loadSmartMatches(context, base),
  ]);
  return {
    ...base,
    ...geo,
    matches,
    providers: {
      weather: geo.weather ? "open-meteo" : null,
      events: geo.events.length ? "ticketmaster" : null,
    },
  };
}

export const getPhase3Context = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => loadPhase3Context(context));

export const organizeSmartDay = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((raw: unknown): SmartDayInput => {
    const data = raw as Partial<SmartDayInput>;
    const mode: PlannerMode = ["day", "nearby", "food", "activity", "trip"].includes(
      String(data.mode),
    )
      ? (data.mode as PlannerMode)
      : "day";
    const pace: Pace = ["relaxed", "balanced", "intense"].includes(String(data.pace))
      ? (data.pace as Pace)
      : "balanced";
    return {
      mode,
      city: cleanText(data.city, 100) || undefined,
      country: cleanText(data.country, 80) || undefined,
      budget: Math.round(safeNumber(data.budget, 80, 0, 5_000)),
      availableHours: Math.round(safeNumber(data.availableHours, 8, 1, 16)),
      pace,
      notes: cleanText(data.notes, 500) || undefined,
    };
  })
  .handler(async ({ data, context }) => {
    const smartContext = await loadPhase3Context(context, data);
    const destination = [smartContext.location.city, smartContext.location.country]
      .filter(Boolean)
      .join(", ");
    if (!destination) {
      throw new Error("Ajoute une ville ou un voyage à venir pour organiser ta journée.");
    }

    // Journée organisée par le planificateur à règles (sans IA, sans quota IA).
    const city = smartContext.location.city || smartContext.location.country;
    const geocode = smartContext.geocode;
    const day = new Date().toISOString().slice(0, 10);
    const interests = (
      smartContext.intent?.interests?.length
        ? smartContext.intent.interests
        : smartContext.profile?.interests
    ) ?? [];
    const preferences = parsePlannerPreferences(`${data.notes ?? ""}`, interests);
    const pace = data.pace === "relaxed" ? "calme" : data.pace === "intense" ? "intense" : "normal";
    let places: PlannerPlace[] = [];
    try {
      places = await loadPlannerPlaces(
        context.supabase as unknown as SearchRpcClient,
        { city, latitude: geocode?.lat ?? null, longitude: geocode?.lng ?? null },
        { wheelchair: preferences.wheelchair },
      );
    } catch {
      throw new Error("Le planificateur GlobeLink est momentanément indisponible.");
    }
    const request: PlannerRequest = {
      city,
      days: [day],
      travelers: 1,
      budget: data.budget ?? null,
      pace: data.mode === "activity" ? "intense" : data.mode === "food" ? "calme" : pace,
      interests: preferences.interests,
      keywords: preferences.keywords,
      wheelchair: preferences.wheelchair,
      children: preferences.children,
      budgetPreference: preferences.budgetPreference,
      avoidTitles: [],
      existingHotel: "hébergement non concerné",
      arrivalDay: null,
      departureDay: null,
      costs: travelCostBands({ city, country: smartContext.location.country, travelers: 1 }),
    };
    const plan = planTrip(places, request);
    const answer = renderSmartDay(plan, request, {
      weather: smartContext.weather,
      events: smartContext.events,
      matches: smartContext.matches,
    });
    const providerName = "globelink-planner";
    const modelId = null;
    const remaining = null;

    return {
      answer,
      remaining,
      providerName,
      modelId,
      context: {
        destination,
        weather: smartContext.weather,
        events: smartContext.events,
        matches: smartContext.matches,
        trip: smartContext.trip,
      },
    };
  });
