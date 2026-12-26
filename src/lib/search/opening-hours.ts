// Lecture d'un sous-ensemble sûr du format OpenStreetMap `opening_hours`.
// Tout ce qui n'est pas compris (mois, jours fériés précis, semaines, lever du
// soleil…) rend l'horaire « inconnu » : on ne devine jamais une ouverture.

export type OpeningInterval = { start: number; end: number }; // minutes depuis 00:00, end peut dépasser 1440
export type OpeningSchedule = {
  alwaysOpen: boolean;
  /** Index 0 = lundi … 6 = dimanche. */
  days: OpeningInterval[][];
};

const DAY_CODES = ["mo", "tu", "we", "th", "fr", "sa", "su"] as const;
const MAX_LENGTH = 400;

function dayIndex(code: string) {
  return DAY_CODES.indexOf(code.toLowerCase() as (typeof DAY_CODES)[number]);
}

function parseDaySelector(selector: string): number[] | null {
  const days = new Set<number>();
  for (const part of selector.split(",")) {
    const token = part.trim();
    if (!token) return null;
    const range = token.match(/^([A-Za-z]{2})\s*-\s*([A-Za-z]{2})$/);
    if (range) {
      const from = dayIndex(range[1]);
      const to = dayIndex(range[2]);
      if (from < 0 || to < 0) return null;
      for (let i = from; ; i = (i + 1) % 7) {
        days.add(i);
        if (i === to) break;
      }
      continue;
    }
    const single = dayIndex(token);
    if (single < 0) return null;
    days.add(single);
  }
  return days.size ? Array.from(days) : null;
}

function parseTime(value: string): number | null {
  const match = value.trim().match(/^(\d{1,2}):(\d{2})$/);
  if (!match) return null;
  const hours = Number(match[1]);
  const minutes = Number(match[2]);
  if (hours > 24 || minutes > 59 || (hours === 24 && minutes > 0)) return null;
  return hours * 60 + minutes;
}

function parseTimes(value: string): OpeningInterval[] | null {
  const intervals: OpeningInterval[] = [];
  for (const part of value.split(",")) {
    const [rawStart, rawEnd, extra] = part.split("-");
    if (extra !== undefined || rawStart === undefined || rawEnd === undefined) return null;
    const start = parseTime(rawStart);
    let end = parseTime(rawEnd.replace(/\+$/, ""));
    if (start === null || end === null) return null;
    if (end <= start) end += 24 * 60; // ouverture qui passe minuit
    intervals.push({ start, end });
  }
  return intervals.length ? intervals : null;
}

/** Retourne `null` si l'horaire est absent ou hors du sous-ensemble compris. */
export function parseOpeningHours(value: string | null | undefined): OpeningSchedule | null {
  const text = String(value ?? "").trim();
  if (!text || text.length > MAX_LENGTH) return null;
  if (/^24\/7$/i.test(text)) {
    return {
      alwaysOpen: true,
      days: DAY_CODES.map(() => [{ start: 0, end: 24 * 60 }]),
    };
  }

  const days: OpeningInterval[][] = DAY_CODES.map(() => []);
  let understoodRule = false;
  for (const rawRule of text.split(";")) {
    const rule = rawRule.trim();
    if (!rule) continue;
    // Jours fériés : sans calendrier officiel, on ignore la règle sans conclure.
    if (/^PH\b/i.test(rule)) continue;
    const match = rule.match(/^(?:([A-Za-z]{2}(?:\s*[-,]\s*[A-Za-z]{2})*)\s+)?(.+)$/);
    if (!match) return null;
    const selectedDays = match[1]
      ? parseDaySelector(match[1].replace(/\s+/g, ""))
      : [0, 1, 2, 3, 4, 5, 6];
    if (!selectedDays) return null;
    const body = match[2].trim();
    if (/^(off|closed)$/i.test(body)) {
      for (const day of selectedDays) days[day] = [];
      understoodRule = true;
      continue;
    }
    const intervals = parseTimes(body.replace(/\s+/g, ""));
    if (!intervals) return null;
    for (const day of selectedDays) days[day] = intervals.map((interval) => ({ ...interval }));
    understoodRule = true;
  }
  return understoodRule ? { alwaysOpen: false, days } : null;
}

/** Jour (0 = lundi) et minutes locales d'une date dans un fuseau donné. */
export function localWeekdayAndMinutes(date: Date, timeZone: string) {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone,
    weekday: "short",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(date);
  const weekday =
    parts
      .find((part) => part.type === "weekday")
      ?.value.slice(0, 2)
      .toLowerCase() ?? "";
  const hour = Number(parts.find((part) => part.type === "hour")?.value ?? 0);
  const minute = Number(parts.find((part) => part.type === "minute")?.value ?? 0);
  return { day: dayIndex(weekday), minutes: hour * 60 + minute };
}

export function isOpenAtLocal(schedule: OpeningSchedule, day: number, minutes: number) {
  if (schedule.alwaysOpen) return true;
  if (schedule.days[day]?.some((interval) => minutes >= interval.start && minutes < interval.end))
    return true;
  // Créneau de la veille qui déborde après minuit.
  const previous = schedule.days[(day + 6) % 7] ?? [];
  return previous.some((interval) => interval.end > 24 * 60 && minutes + 24 * 60 < interval.end);
}

/**
 * `true`/`false` quand l'horaire et le fuseau sont connus, `null` sinon.
 * Le résultat reste indicatif : l'interface rappelle de vérifier sur place.
 */
export function isOpenAt(value: string | null | undefined, date: Date, timeZone: string | null) {
  if (!timeZone) return null;
  const schedule = parseOpeningHours(value);
  if (!schedule) return null;
  try {
    const { day, minutes } = localWeekdayAndMinutes(date, timeZone);
    if (day < 0) return null;
    return isOpenAtLocal(schedule, day, minutes);
  } catch {
    return null;
  }
}

/** Créneaux d'ouverture connus pour un jour donné (0 = lundi), ou `null` si inconnus. */
export function openIntervalsOn(value: string | null | undefined, day: number) {
  const schedule = parseOpeningHours(value);
  if (!schedule) return null;
  return schedule.days[day] ?? [];
}

function normalizeCountry(country: string) {
  return country
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z]+/g, " ")
    .trim();
}

// Pays à un seul fuseau (noms français et anglais courants).
const COUNTRY_TIME_ZONES: Record<string, string> = {
  france: "Europe/Paris",
  belgique: "Europe/Brussels",
  belgium: "Europe/Brussels",
  suisse: "Europe/Zurich",
  switzerland: "Europe/Zurich",
  luxembourg: "Europe/Luxembourg",
  espagne: "Europe/Madrid",
  spain: "Europe/Madrid",
  portugal: "Europe/Lisbon",
  italie: "Europe/Rome",
  italy: "Europe/Rome",
  allemagne: "Europe/Berlin",
  germany: "Europe/Berlin",
  autriche: "Europe/Vienna",
  austria: "Europe/Vienna",
  "pays bas": "Europe/Amsterdam",
  netherlands: "Europe/Amsterdam",
  "royaume uni": "Europe/London",
  "united kingdom": "Europe/London",
  irlande: "Europe/Dublin",
  ireland: "Europe/Dublin",
  grece: "Europe/Athens",
  greece: "Europe/Athens",
  croatie: "Europe/Zagreb",
  croatia: "Europe/Zagreb",
  tchequie: "Europe/Prague",
  "czech republic": "Europe/Prague",
  czechia: "Europe/Prague",
  hongrie: "Europe/Budapest",
  hungary: "Europe/Budapest",
  pologne: "Europe/Warsaw",
  poland: "Europe/Warsaw",
  danemark: "Europe/Copenhagen",
  denmark: "Europe/Copenhagen",
  suede: "Europe/Stockholm",
  sweden: "Europe/Stockholm",
  norvege: "Europe/Oslo",
  norway: "Europe/Oslo",
  finlande: "Europe/Helsinki",
  finland: "Europe/Helsinki",
  islande: "Atlantic/Reykjavik",
  iceland: "Atlantic/Reykjavik",
  roumanie: "Europe/Bucharest",
  romania: "Europe/Bucharest",
  turquie: "Europe/Istanbul",
  turkey: "Europe/Istanbul",
  maroc: "Africa/Casablanca",
  morocco: "Africa/Casablanca",
  tunisie: "Africa/Tunis",
  tunisia: "Africa/Tunis",
  algerie: "Africa/Algiers",
  algeria: "Africa/Algiers",
  egypte: "Africa/Cairo",
  egypt: "Africa/Cairo",
  senegal: "Africa/Dakar",
  ghana: "Africa/Accra",
  nigeria: "Africa/Lagos",
  kenya: "Africa/Nairobi",
  tanzanie: "Africa/Dar_es_Salaam",
  tanzania: "Africa/Dar_es_Salaam",
  ethiopie: "Africa/Addis_Ababa",
  ethiopia: "Africa/Addis_Ababa",
  "afrique du sud": "Africa/Johannesburg",
  "south africa": "Africa/Johannesburg",
  japon: "Asia/Tokyo",
  japan: "Asia/Tokyo",
  "coree du sud": "Asia/Seoul",
  "south korea": "Asia/Seoul",
  chine: "Asia/Shanghai",
  china: "Asia/Shanghai",
  "hong kong": "Asia/Hong_Kong",
  taiwan: "Asia/Taipei",
  thailande: "Asia/Bangkok",
  thailand: "Asia/Bangkok",
  vietnam: "Asia/Ho_Chi_Minh",
  cambodge: "Asia/Phnom_Penh",
  cambodia: "Asia/Phnom_Penh",
  malaisie: "Asia/Kuala_Lumpur",
  malaysia: "Asia/Kuala_Lumpur",
  singapour: "Asia/Singapore",
  singapore: "Asia/Singapore",
  philippines: "Asia/Manila",
  inde: "Asia/Kolkata",
  india: "Asia/Kolkata",
  "sri lanka": "Asia/Colombo",
  nepal: "Asia/Kathmandu",
  "emirats arabes unis": "Asia/Dubai",
  "united arab emirates": "Asia/Dubai",
  qatar: "Asia/Qatar",
  oman: "Asia/Muscat",
  jordanie: "Asia/Amman",
  jordan: "Asia/Amman",
  "arabie saoudite": "Asia/Riyadh",
  "saudi arabia": "Asia/Riyadh",
  "nouvelle zelande": "Pacific/Auckland",
  "new zealand": "Pacific/Auckland",
  colombie: "America/Bogota",
  colombia: "America/Bogota",
  perou: "America/Lima",
  peru: "America/Lima",
  argentine: "America/Argentina/Buenos_Aires",
  argentina: "America/Argentina/Buenos_Aires",
  uruguay: "America/Montevideo",
  bolivie: "America/La_Paz",
  bolivia: "America/La_Paz",
  equateur: "America/Guayaquil",
  ecuador: "America/Guayaquil",
  "costa rica": "America/Costa_Rica",
  panama: "America/Panama",
  cuba: "America/Havana",
  "porto rico": "America/Puerto_Rico",
  "puerto rico": "America/Puerto_Rico",
};

/**
 * Fuseau horaire probable d'un lieu. Pour les grands pays à plusieurs fuseaux,
 * la longitude départage grossièrement ; sinon on renvoie `null` (inconnu).
 */
export function timeZoneForPlace(country: string | null | undefined, longitude?: number | null) {
  const key = normalizeCountry(String(country ?? ""));
  if (!key) return null;
  const direct = COUNTRY_TIME_ZONES[key];
  if (direct) return direct;
  const lng = typeof longitude === "number" && Number.isFinite(longitude) ? longitude : null;
  if (lng === null) return null;
  if (key === "etats unis" || key === "united states" || key === "usa") {
    if (lng < -115) return "America/Los_Angeles";
    if (lng < -101) return "America/Denver";
    if (lng < -85) return "America/Chicago";
    return "America/New_York";
  }
  if (key === "canada") {
    if (lng < -115) return "America/Vancouver";
    if (lng < -101) return "America/Edmonton";
    if (lng < -90) return "America/Winnipeg";
    if (lng < -64) return "America/Toronto";
    return "America/Halifax";
  }
  if (key === "mexique" || key === "mexico")
    return lng < -106 ? "America/Tijuana" : "America/Mexico_City";
  if (key === "bresil" || key === "brazil")
    return lng < -60 ? "America/Manaus" : "America/Sao_Paulo";
  if (key === "australie" || key === "australia") {
    if (lng < 129) return "Australia/Perth";
    if (lng < 141) return "Australia/Adelaide";
    return "Australia/Sydney";
  }
  if (key === "indonesie" || key === "indonesia") {
    if (lng < 114) return "Asia/Jakarta";
    if (lng < 125) return "Asia/Makassar";
    return "Asia/Jayapura";
  }
  if (key === "chili" || key === "chile") return "America/Santiago";
  return null;
}
