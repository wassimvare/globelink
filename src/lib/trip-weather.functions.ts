import { createServerFn } from "@tanstack/react-start";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { localCityPoint } from "@/lib/geocoding/gazetteer";
import { MET_FORECAST_DAYS } from "@/lib/weather/met-norway";

// Météo d'une journée du carnet : prévisions MET Norway (0 à 9 jours), en
// cache. Il n'existe pas de source libre et gratuite pour un usage commercial
// couvrant la météo passée ou saisonnière : ces dates restent sans météo
// automatique (l'ancienne source Open-Meteo est réservée au non-commercial).

const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;

type TripDayWeather = {
  icon: string;
  label: string;
  temperature: number;
  temperatureMin: number | null;
  temperatureMax: number;
  summary: string;
  source: "forecast";
};

function isoDayTimestamp(day: string) {
  const parsed = new Date(`${day}T00:00:00Z`);
  if (Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== day) return null;
  return parsed.getTime();
}

function utcTodayTimestamp(now = new Date()) {
  return Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
}

export function weatherModeForDay(day: string, now = new Date()) {
  const target = isoDayTimestamp(day);
  if (target == null) return "unavailable" as const;
  const distance = Math.round((target - utcTodayTimestamp(now)) / 86_400_000);
  if (distance < 0) return "historical" as const;
  if (distance <= MET_FORECAST_DAYS) return "forecast" as const;
  return "seasonal" as const;
}

async function destinationPoint(city: string | null, country: string | null) {
  const name = String(city ?? "").trim();
  if (!name) return null;
  const local = localCityPoint(name, country);
  if (local) return local;
  const { geocodeCityForServer } = await import("@/lib/place-geocoding.functions");
  try {
    return await geocodeCityForServer({ city: name, country: String(country ?? "").trim() });
  } catch {
    return null;
  }
}

export const refreshTripDayWeather = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((input: unknown) => {
    const data = input as { tripId?: unknown; day?: unknown };
    const tripId = String(data.tripId ?? "").trim();
    const day = String(data.day ?? "").trim();
    if (!/^[0-9a-f-]{36}$/i.test(tripId)) throw new Error("Voyage invalide.");
    if (!DAY_RE.test(day) || isoDayTimestamp(day) == null) throw new Error("Date météo invalide.");
    return { tripId, day };
  })
  .handler(async ({ data, context }) => {
    const db = context.supabase as any;
    const { data: trip, error: tripError } = await db
      .from("trips")
      .select("id,city,country,starts_on,ends_on")
      .eq("id", data.tripId)
      .eq("user_id", context.userId)
      .maybeSingle();

    if (tripError || !trip) throw new Error("Voyage introuvable.");

    const destination = [trip.city, trip.country].filter(Boolean).join(", ").trim();
    if (!destination) throw new Error("Ajoute une destination au voyage pour afficher la météo.");

    const mode = weatherModeForDay(data.day);
    if (mode === "historical")
      throw new Error("Météo passée indisponible : aucune source libre ne la fournit pour GlobeLink.");
    if (mode !== "forecast")
      throw new Error(
        `Prévisions disponibles ${MET_FORECAST_DAYS} jours à l'avance seulement (MET Norway).`,
      );

    const point = await destinationPoint(trip.city, trip.country);
    if (!point) throw new Error("Météo indisponible pour cette destination.");

    const { dailyForecastFor } = await import("@/lib/weather/weather.server");
    const lookup = await dailyForecastFor({
      latitude: point.lat,
      longitude: point.lng,
      day: data.day,
      country: trip.country,
    });
    if (lookup.status !== "ok") throw new Error(lookup.message);
    const forecast = lookup.weather;
    if (forecast.temperatureMax === null || forecast.temperature === null)
      throw new Error("Météo non disponible pour cette date.");
    const weather: TripDayWeather = {
      icon: forecast.icon,
      label: forecast.label,
      temperature: forecast.temperature,
      temperatureMin: forecast.temperatureMin,
      temperatureMax: forecast.temperatureMax,
      summary: `Prévision ${forecast.label.toLowerCase()} · MET Norway (CC BY 4.0)`,
      source: "forecast",
    };

    const { data: saved, error: dayError } = await db
      .from("trip_days")
      .upsert(
        {
          trip_id: trip.id,
          user_id: context.userId,
          day_date: data.day,
          weather_icon: weather.icon,
          weather_temp: weather.temperature,
          weather_summary: weather.summary,
          updated_at: new Date().toISOString(),
        },
        { onConflict: "trip_id,day_date" },
      )
      .select("weather_icon,weather_temp,weather_summary")
      .single();
    if (dayError || !saved) throw new Error("Impossible d’enregistrer la météo de cette journée.");

    return {
      ...weather,
      icon: saved.weather_icon ?? weather.icon,
      temperature: saved.weather_temp == null ? weather.temperature : Number(saved.weather_temp),
      summary: saved.weather_summary ?? weather.summary,
    };
  });
