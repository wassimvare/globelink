// Prévisions MET Norway (api.met.no, Locationforecast 2.0 « compact »).
// Données CC BY 4.0 / NLOD 2.0, usage commercial autorisé. Conditions :
// User-Agent identifiable avec contact, cache (Expires / If-Modified-Since,
// au moins 3 h hors pays nordiques), coordonnées à 4 décimales au plus.
// Les conditions doivent être acceptées par une personne responsable avant
// l'activation (Administration > Catalogue web).

export const MET_FORECAST_URL = "https://api.met.no/weatherapi/locationforecast/2.0/compact";
export const MET_ATTRIBUTION =
  "Données météo : MET Norway (Institut météorologique norvégien), CC BY 4.0";
export const MET_ATTRIBUTION_URL = "https://api.met.no/";
export const MET_TERMS_URL = "https://api.met.no/doc/TermsOfService";
export const MET_MIN_CACHE_MS = 3 * 60 * 60 * 1000;
export const MET_FORECAST_DAYS = 9;

export type MetTimeseries = {
  time: string;
  data?: {
    instant?: { details?: { air_temperature?: number } };
    next_1_hours?: {
      summary?: { symbol_code?: string };
      details?: { precipitation_amount?: number };
    };
    next_6_hours?: {
      summary?: { symbol_code?: string };
      details?: { precipitation_amount?: number };
    };
    next_12_hours?: { summary?: { symbol_code?: string } };
  };
};

export type MetForecast = { properties?: { timeseries?: MetTimeseries[] } };

export type DailyWeather = {
  day: string;
  icon: string;
  label: string;
  temperatureMin: number | null;
  temperatureMax: number | null;
  temperature: number | null;
  precipitationMm: number | null;
  symbolCode: string | null;
  attribution: string;
};

/** Arrondi à 2 décimales (≈ 1 km) : conforme (≤ 4) et meilleur taux de cache. */
export function metCoordinates(latitude: number, longitude: number) {
  return {
    latitude: Math.round(latitude * 100) / 100,
    longitude: Math.round(longitude * 100) / 100,
  };
}

export function metForecastUrl(latitude: number, longitude: number) {
  const point = metCoordinates(latitude, longitude);
  const url = new URL(MET_FORECAST_URL);
  url.searchParams.set("lat", point.latitude.toFixed(2));
  url.searchParams.set("lon", point.longitude.toFixed(2));
  return url.toString();
}

const SYMBOLS: Array<{ pattern: RegExp; icon: string; label: string }> = [
  { pattern: /thunder/, icon: "⛈️", label: "Orage" },
  { pattern: /snow|sleet/, icon: "❄️", label: "Neige ou neige fondue" },
  { pattern: /heavyrain/, icon: "🌧️", label: "Fortes pluies" },
  { pattern: /rainshowers/, icon: "🌦️", label: "Averses" },
  { pattern: /rain/, icon: "🌧️", label: "Pluie" },
  { pattern: /fog/, icon: "🌫️", label: "Brouillard" },
  { pattern: /^cloudy/, icon: "☁️", label: "Nuageux" },
  { pattern: /partlycloudy/, icon: "⛅️", label: "Éclaircies" },
  { pattern: /fair/, icon: "🌤️", label: "Plutôt ensoleillé" },
  { pattern: /clearsky/, icon: "☀️", label: "Ensoleillé" },
];

export function metSymbol(code: string | null | undefined) {
  const base = String(code ?? "").replace(/_(day|night|polartwilight)$/, "");
  return SYMBOLS.find((symbol) => symbol.pattern.test(base)) ?? { icon: "⛅️", label: "Variable" };
}

function localDayAndHour(iso: string, timeZone: string) {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    hourCycle: "h23",
  }).formatToParts(new Date(iso));
  const get = (type: string) => parts.find((part) => part.type === type)?.value ?? "";
  return { day: `${get("year")}-${get("month")}-${get("day")}`, hour: Number(get("hour")) };
}

// Gravité des symboles : la journée retient le temps le plus marquant de 9 h à 21 h.
function severity(code: string) {
  const index = SYMBOLS.findIndex((symbol) =>
    symbol.pattern.test(code.replace(/_(day|night|polartwilight)$/, "")),
  );
  return index === -1 ? SYMBOLS.length : index;
}

/** Résumé quotidien (heure locale de la destination) à partir de la série MET. */
export function dailyWeather(
  forecast: MetForecast,
  day: string,
  timeZone = "UTC",
): DailyWeather | null {
  const rows = (forecast.properties?.timeseries ?? [])
    .map((entry) => ({ entry, local: localDayAndHour(entry.time, timeZone) }))
    .filter((row) => row.local.day === day);
  if (!rows.length) return null;
  const temperatures = rows
    .map((row) => row.entry.data?.instant?.details?.air_temperature)
    .filter((value): value is number => typeof value === "number" && Number.isFinite(value));
  const daytime = rows.filter((row) => row.local.hour >= 9 && row.local.hour <= 21);
  const symbols = (daytime.length ? daytime : rows)
    .map(
      (row) =>
        row.entry.data?.next_1_hours?.summary?.symbol_code ??
        row.entry.data?.next_6_hours?.summary?.symbol_code ??
        null,
    )
    .filter((code): code is string => Boolean(code));
  const symbolCode = symbols.sort((a, b) => severity(a) - severity(b))[0] ?? null;
  // Cumul : pas horaires quand ils existent, sinon pas de 6 h (sans double compte).
  let precipitation = 0;
  let covered = false;
  let skipUntil = 0;
  for (const row of rows) {
    const time = new Date(row.entry.time).getTime();
    if (time < skipUntil) continue;
    const hourly = row.entry.data?.next_1_hours?.details?.precipitation_amount;
    const sixHours = row.entry.data?.next_6_hours?.details?.precipitation_amount;
    if (typeof hourly === "number") {
      precipitation += hourly;
      covered = true;
    } else if (typeof sixHours === "number") {
      precipitation += sixHours;
      covered = true;
      skipUntil = time + 6 * 3_600_000;
    }
  }
  const min = temperatures.length ? Math.min(...temperatures) : null;
  const max = temperatures.length ? Math.max(...temperatures) : null;
  const symbol = metSymbol(symbolCode);
  return {
    day,
    icon: symbol.icon,
    label: symbol.label,
    temperatureMin: min === null ? null : Math.round(min * 10) / 10,
    temperatureMax: max === null ? null : Math.round(max * 10) / 10,
    temperature: min === null || max === null ? null : Math.round((min + max) / 2),
    precipitationMm: covered ? Math.round(precipitation * 10) / 10 : null,
    symbolCode,
    attribution: MET_ATTRIBUTION,
  };
}

/** Échéance de cache : en-tête Expires, jamais moins de 3 h. */
export function metCacheExpiry(expiresHeader: string | null, now = new Date()) {
  const minimum = now.getTime() + MET_MIN_CACHE_MS;
  const parsed = expiresHeader ? Date.parse(expiresHeader) : Number.NaN;
  return new Date(Number.isFinite(parsed) ? Math.max(parsed, minimum) : minimum);
}

/** User-Agent exigé : nom de l'application + contact (site ou e-mail). */
export function metUserAgent(contact: string) {
  const target = contact
    .replace(/[\r\n]/g, " ")
    .trim()
    .slice(0, 160);
  return `GlobeLink/1.0 (${target})`;
}
