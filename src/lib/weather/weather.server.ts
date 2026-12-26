// Prévisions météo à la demande, avec cache PostgreSQL partagé (table
// weather_forecast_cache) et cache mémoire. Aucune collecte de masse :
// une requête MET Norway par point (≈ 1 km) au plus toutes les 3 h.
// La source reste coupée tant que l'administrateur n'a pas accepté les
// conditions MET Norway et renseigné un contact.

import { timeZoneForPlace } from "@/lib/search/opening-hours";
import {
  dailyWeather,
  type DailyWeather,
  MET_FORECAST_DAYS,
  metCacheExpiry,
  metCoordinates,
  metForecastUrl,
  metUserAgent,
  type MetForecast,
} from "./met-norway";

export type WeatherLookup =
  | { status: "ok"; weather: DailyWeather }
  | { status: "disabled" | "out_of_range" | "unavailable"; message: string };

export const WEATHER_DISABLED_MESSAGE =
  "Météo non activée : l'administrateur doit accepter les conditions de MET Norway (Administration > Catalogue web).";

type MetSettings = { enabled: boolean; contact: string | null };
type CachedForecast = { payload: MetForecast; expiresAt: number; lastModified: string | null };

const memory = new Map<string, CachedForecast>();
let settingsCache: { value: MetSettings; expiresAt: number } | null = null;
let queue: Promise<unknown> = Promise.resolve();

async function adminDb(): Promise<any | null> {
  if (typeof process === "undefined" || !process.env.SUPABASE_SERVICE_ROLE_KEY) return null;
  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
  return supabaseAdmin as any;
}

export async function metSettings(db?: any): Promise<MetSettings> {
  if (settingsCache && settingsCache.expiresAt > Date.now()) return settingsCache.value;
  const client = db ?? (await adminDb());
  let value: MetSettings = { enabled: false, contact: null };
  if (client) {
    const { data } = await client
      .from("catalog_source_settings")
      .select("enabled,terms_accepted_at,config")
      .eq("source", "met_norway")
      .maybeSingle();
    const contact = typeof data?.config?.contact === "string" ? data.config.contact.trim() : "";
    value = {
      enabled: Boolean(data?.enabled && data?.terms_accepted_at && contact),
      contact: contact || null,
    };
  }
  settingsCache = { value, expiresAt: Date.now() + 5 * 60_000 };
  return value;
}

export function resetWeatherCachesForTests() {
  memory.clear();
  settingsCache = null;
}

function daysFromToday(day: string, now: Date) {
  const target = Date.parse(`${day}T00:00:00Z`);
  const today = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  return Math.round((target - today) / 86_400_000);
}

/** Une seule requête MET à la fois depuis ce serveur. */
function serial<T>(task: () => Promise<T>) {
  const run = queue.then(task, task);
  queue = run.catch(() => undefined);
  return run;
}

async function loadForecast(
  latitude: number,
  longitude: number,
  settings: MetSettings,
  options: { db?: any; fetcher?: typeof fetch; now?: Date },
): Promise<MetForecast> {
  const now = options.now ?? new Date();
  const point = metCoordinates(latitude, longitude);
  const key = `${point.latitude.toFixed(2)},${point.longitude.toFixed(2)}`;
  const inMemory = memory.get(key);
  if (inMemory && inMemory.expiresAt > now.getTime()) return inMemory.payload;

  const db = options.db ?? (await adminDb());
  let stored: CachedForecast | null = inMemory ?? null;
  if (db && !stored) {
    const { data } = await db
      .from("weather_forecast_cache")
      .select("payload,expires_at,last_modified")
      .eq("cache_key", key)
      .maybeSingle();
    if (data?.payload)
      stored = {
        payload: data.payload,
        expiresAt: Date.parse(data.expires_at),
        lastModified: data.last_modified ?? null,
      };
  }
  if (stored && stored.expiresAt > now.getTime()) {
    memory.set(key, stored);
    return stored.payload;
  }

  return serial(async () => {
    const headers: Record<string, string> = {
      "User-Agent": metUserAgent(settings.contact ?? ""),
      Accept: "application/json",
    };
    if (stored?.lastModified) headers["If-Modified-Since"] = stored.lastModified;
    const response = await (options.fetcher ?? fetch)(metForecastUrl(latitude, longitude), {
      headers,
      signal: AbortSignal.timeout(10_000),
    });
    let payload: MetForecast;
    if (response.status === 304 && stored) payload = stored.payload;
    else if (response.ok) payload = (await response.json()) as MetForecast;
    else throw new Error(`MET_HTTP_${response.status}`);
    const entry: CachedForecast = {
      payload,
      expiresAt: metCacheExpiry(response.headers.get("expires"), now).getTime(),
      lastModified: response.headers.get("last-modified") ?? stored?.lastModified ?? null,
    };
    memory.set(key, entry);
    if (memory.size > 500) memory.delete(memory.keys().next().value as string);
    if (db)
      await db.from("weather_forecast_cache").upsert(
        {
          cache_key: key,
          latitude: point.latitude,
          longitude: point.longitude,
          payload,
          expires_at: new Date(entry.expiresAt).toISOString(),
          last_modified: entry.lastModified,
          fetched_at: now.toISOString(),
        },
        { onConflict: "cache_key" },
      );
    return payload;
  });
}

/** Prévision d'une journée (0 à 9 jours) pour un point, en heure locale. */
export async function dailyForecastFor(
  input: { latitude: number; longitude: number; day: string; country?: string | null },
  options: { db?: any; fetcher?: typeof fetch; now?: Date } = {},
): Promise<WeatherLookup> {
  const settings = await metSettings(options.db);
  if (!settings.enabled) return { status: "disabled", message: WEATHER_DISABLED_MESSAGE };
  const now = options.now ?? new Date();
  const distance = daysFromToday(input.day, now);
  if (!Number.isFinite(distance) || distance < 0 || distance > MET_FORECAST_DAYS)
    return {
      status: "out_of_range",
      message: `Prévisions disponibles pour les ${MET_FORECAST_DAYS} prochains jours seulement (aucune source libre pour la météo passée ou saisonnière).`,
    };
  try {
    const forecast = await loadForecast(input.latitude, input.longitude, settings, options);
    const timeZone = timeZoneForPlace(input.country ?? null, input.longitude) ?? "UTC";
    const weather = dailyWeather(forecast, input.day, timeZone);
    return weather
      ? { status: "ok", weather }
      : { status: "unavailable", message: "Pas de prévision pour cette date." };
  } catch {
    return { status: "unavailable", message: "Météo momentanément indisponible." };
  }
}
