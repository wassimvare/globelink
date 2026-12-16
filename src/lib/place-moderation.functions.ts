import { createServerFn } from "@tanstack/react-start";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { COUNTRIES, PLACE_CATEGORIES } from "@/lib/countries";
import { geocodeCityForServer } from "@/lib/place-geocoding.functions";
import {
  findDuplicates,
  reviewPlaceByRules,
  type DuplicateCandidate,
} from "./moderation/place-rules";

const ALLOWED_CATEGORIES = new Set<string>(PLACE_CATEGORIES.map((category) => category.value));
const DEFAULT_GEOCODING_URL = "https://nominatim.openstreetmap.org/search";
const MODERATION_GEOCODING_TIMEOUT_MS = 5_000;
const MODERATION_GEOCODING_SPACING_MS = 1_100;
let lastModerationGeocodingRequestAt = 0;
let moderationGeocodingQueue: Promise<void> = Promise.resolve();

export type SubmitPlaceInput = {
  name: string;
  category: string;
  country: string;
  city?: string | null;
  description?: string | null;
  lat: number;
  lng: number;
  locationLabel?: string | null;
  imageUrl?: string | null;
};

export type AiPlaceReview = {
  status: "ok" | "review" | "block";
  recommendation: "approve" | "manual_review" | "reject";
  score: number;
  summary: string;
  flags: string[];
};

type PlaceEvidence = {
  placeFound: boolean;
  locationFound: boolean;
  label: string | null;
  distanceKm: number | null;
  provider: "nominatim" | "open-meteo";
};

function cleanText(value: unknown, max: number) {
  const normalized = String(value ?? "")
    .normalize("NFKC")
    .replace(/[<>`{}]/g, " ");
  return Array.from(normalized)
    .map((char) => {
      const code = char.charCodeAt(0);
      return code <= 31 || code === 127 ? " " : char;
    })
    .join("")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, max);
}

function parseLatitude(value: unknown) {
  const number = Number(value);
  if (!Number.isFinite(number) || number < -90 || number > 90)
    throw new Error("Latitude invalide.");
  return number;
}

function parseLongitude(value: unknown) {
  const number = Number(value);
  if (!Number.isFinite(number) || number < -180 || number > 180)
    throw new Error("Longitude invalide.");
  return number;
}

function safeStoragePath(value: unknown) {
  const path = cleanText(value, 400);
  if (!path) return null;
  if (/^https?:\/\//i.test(path) || path.startsWith("/") || path.includes(".."))
    throw new Error("Image invalide.");
  return path;
}

function getGeocodingHeaders() {
  const headers = new Headers({
    Accept: "application/json",
    "Accept-Language": "fr,en;q=0.8",
  });
  const appUrl = process.env.PUBLIC_APP_URL?.trim();
  const userAgent =
    process.env.GEOCODING_USER_AGENT?.trim() ||
    `GlobeLink/10.8.14${appUrl ? ` (${appUrl})` : " (local-development)"}`;
  headers.set("User-Agent", userAgent);
  if (appUrl) headers.set("Referer", appUrl);
  return headers;
}

function distanceKm(a: { lat: number; lng: number }, b: { lat: number; lng: number }) {
  const radius = 6_371;
  const toRad = (value: number) => (value * Math.PI) / 180;
  const dLat = toRad(b.lat - a.lat);
  const dLng = toRad(b.lng - a.lng);
  const lat1 = toRad(a.lat);
  const lat2 = toRad(b.lat);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLng / 2) ** 2;
  return 2 * radius * Math.asin(Math.min(1, Math.sqrt(h)));
}

async function waitForModerationGeocodingSlot() {
  const run = moderationGeocodingQueue.then(async () => {
    const delay = Math.max(
      0,
      MODERATION_GEOCODING_SPACING_MS - (Date.now() - lastModerationGeocodingRequestAt),
    );
    if (delay > 0) await new Promise((resolve) => setTimeout(resolve, delay));
    lastModerationGeocodingRequestAt = Date.now();
  });
  moderationGeocodingQueue = run.then(
    () => undefined,
    () => undefined,
  );
  await run;
}

async function findPlaceEvidence(input: SubmitPlaceInput): Promise<PlaceEvidence> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), MODERATION_GEOCODING_TIMEOUT_MS);
  try {
    await waitForModerationGeocodingSlot();
    const baseUrl = process.env.GEOCODING_BASE_URL?.trim() || DEFAULT_GEOCODING_URL;
    const url = new URL(baseUrl);
    url.searchParams.set("q", [input.name, input.city, input.country].filter(Boolean).join(", "));
    url.searchParams.set("format", "jsonv2");
    url.searchParams.set("limit", "1");
    url.searchParams.set("addressdetails", "1");
    url.searchParams.set("accept-language", "fr");
    const email = process.env.GEOCODING_EMAIL?.trim();
    if (email) url.searchParams.set("email", email);

    const response = await fetch(url, {
      headers: getGeocodingHeaders(),
      signal: controller.signal,
    });
    if (!response.ok) throw new Error("geocoding failed");

    const rows = (await response.json()) as Array<{
      lat?: string;
      lon?: string;
      display_name?: string;
      name?: string;
    }>;
    const row = Array.isArray(rows) ? rows[0] : null;
    const evidenceLat = Number(row?.lat);
    const evidenceLng = Number(row?.lon);
    if (
      !row ||
      !Number.isFinite(evidenceLat) ||
      evidenceLat < -90 ||
      evidenceLat > 90 ||
      !Number.isFinite(evidenceLng) ||
      evidenceLng < -180 ||
      evidenceLng > 180
    ) {
      throw new Error("place not found");
    }

    return {
      placeFound: true,
      locationFound: true,
      label: cleanText(row.display_name || row.name || "Lieu trouvé", 260),
      distanceKm:
        Math.round(
          distanceKm({ lat: input.lat, lng: input.lng }, { lat: evidenceLat, lng: evidenceLng }) *
            10,
        ) / 10,
      provider: "nominatim",
    };
  } catch {
    if (input.city) {
      try {
        const cityResult = await geocodeCityForServer({ city: input.city, country: input.country });
        return {
          placeFound: false,
          locationFound: true,
          label: cityResult.label,
          distanceKm:
            Math.round(
              distanceKm(
                { lat: input.lat, lng: input.lng },
                { lat: cityResult.lat, lng: cityResult.lng },
              ) * 10,
            ) / 10,
          provider: cityResult.provider,
        };
      } catch {
        // Fallback below.
      }
    }

    return {
      placeFound: false,
      locationFound: false,
      label: null,
      distanceKm: null,
      provider: "nominatim",
    };
  } finally {
    clearTimeout(timeout);
  }
}

export function moderationStatusFromAiReview(review: AiPlaceReview) {
  return review.status === "ok" ? "pending" : "ai_flagged";
}

function toCoordinate(value: unknown) {
  const number = typeof value === "number" ? value : Number(value);
  return value === null || value === undefined || !Number.isFinite(number) ? null : number;
}

/** Lieux proches déjà connus (communauté et catalogue) pour repérer les doublons. */
async function loadDuplicateCandidates(db: any, input: SubmitPlaceInput, excludeId?: string) {
  const delta = 0.004; // ≈ 400 m
  const [places, catalog] = await Promise.all([
    db
      .from("places")
      .select("id,name,lat,lng")
      .gte("lat", input.lat - delta)
      .lte("lat", input.lat + delta)
      .gte("lng", input.lng - delta)
      .lte("lng", input.lng + delta)
      .limit(40),
    db
      .from("external_catalog_items")
      .select("title,latitude,longitude")
      .eq("published", true)
      .gte("latitude", input.lat - delta)
      .lte("latitude", input.lat + delta)
      .gte("longitude", input.lng - delta)
      .lte("longitude", input.lng + delta)
      .limit(40),
  ]);
  return [
    ...((places?.data ?? []) as any[])
      .filter((row) => row.id !== excludeId)
      .map((row) => ({
        name: String(row.name ?? ""),
        lat: toCoordinate(row.lat),
        lng: toCoordinate(row.lng),
        source: "communaute" as const,
      })),
    ...((catalog?.data ?? []) as any[]).map((row) => ({
      name: String(row.title ?? ""),
      lat: toCoordinate(row.latitude),
      lng: toCoordinate(row.longitude),
      source: "catalogue" as const,
    })),
  ];
}

/**
 * Analyse d'un lieu proposé par règles (sans IA) : mots interdits, données
 * personnelles, liens suspects, coordonnées incohérentes, doublons. Le lieu
 * part toujours dans la file de modération manuelle de l'administrateur.
 */
export async function reviewPlaceWithRules(
  input: SubmitPlaceInput,
  options: { db?: any; excludeId?: string } = {},
): Promise<AiPlaceReview> {
  const evidence = await findPlaceEvidence(input);
  let duplicates: DuplicateCandidate[] = [];
  if (options.db) {
    try {
      duplicates = findDuplicates(
        input,
        await loadDuplicateCandidates(options.db, input, options.excludeId),
      );
    } catch {
      duplicates = [];
    }
  }
  return reviewPlaceByRules(input, evidence, duplicates);
}

async function getPlaceWriteDb(context: { supabase: any }) {
  if (typeof process !== "undefined" && process.env.SUPABASE_SERVICE_ROLE_KEY) {
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    return { db: supabaseAdmin as any, canWriteAiReview: true };
  }
  return { db: context.supabase as any, canWriteAiReview: false };
}

async function assertConfirmedUser(context: { supabase: any; userId: string }) {
  const { data, error } = await context.supabase.auth.getUser();
  const user = data?.user;
  if (error || !user || user.id !== context.userId) throw new Error("Session invalide.");
  if (user.is_anonymous) throw new Error("Compte anonyme non autorisé.");
  if (!user.email_confirmed_at && !user.confirmed_at) {
    throw new Error("Confirme ton adresse e-mail avant d'ajouter un lieu.");
  }
}

function assertOwnedPlaceImagePath(path: string | null | undefined, userId: string) {
  if (!path) return;
  if (!path.startsWith(`${userId}/places/`)) throw new Error("Image invalide.");
}

const PLACE_STATUS_SELECT =
  "id,name,category,country,city,description,image_url,lat,lng,created_at,moderation_status,moderation_reviewed_at,moderation_rejection_reason";

export const getPlaceStatusForCurrentUser = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .validator((raw: unknown) => {
    const data = raw as { id?: string };
    const id = String(data.id ?? "");
    if (!/^[0-9a-f-]{36}$/i.test(id)) throw new Error("Lieu invalide.");
    return { id };
  })
  .handler(async ({ data, context }) => {
    const { data: place, error } = await context.supabase
      .from("places")
      .select(PLACE_STATUS_SELECT)
      .eq("id", data.id)
      .maybeSingle();
    if (error) throw new Error(error.message);
    if (!place) return null;
    return place;
  });

export const submitPlaceForReview = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((raw: unknown): SubmitPlaceInput => {
    const data = raw as Partial<SubmitPlaceInput>;
    const name = cleanText(data.name, 120);
    if (name.length < 2) throw new Error("Nom du lieu invalide.");

    const category = cleanText(data.category, 40);
    if (!ALLOWED_CATEGORIES.has(category)) throw new Error("Catégorie invalide.");

    const country = cleanText(data.country, 80);
    if (!COUNTRIES.includes(country)) throw new Error("Pays invalide.");

    const city = cleanText(data.city, 100) || null;
    const description = cleanText(data.description, 1_500) || null;
    const lat = parseLatitude(data.lat);
    const lng = parseLongitude(data.lng);
    const locationLabel = cleanText(data.locationLabel, 260) || null;
    const imageUrl = safeStoragePath(data.imageUrl);

    return { name, category, country, city, description, lat, lng, locationLabel, imageUrl };
  })
  .handler(async ({ data, context }) => {
    await assertConfirmedUser(context);
    assertOwnedPlaceImagePath(data.imageUrl, context.userId);
    const { db, canWriteAiReview } = await getPlaceWriteDb(context);
    const aiReview = await reviewPlaceWithRules(data, { db });
    const now = new Date().toISOString();
    const moderationStatus = moderationStatusFromAiReview(aiReview);

    const payload: Record<string, unknown> = {
      user_id: context.userId,
      name: data.name,
      category: data.category,
      country: data.country,
      city: data.city,
      description: data.description,
      lat: data.lat,
      lng: data.lng,
      image_url: data.imageUrl,
    };

    if (canWriteAiReview) {
      Object.assign(payload, {
        moderation_status: moderationStatus,
        moderation_ai_score: aiReview.score,
        moderation_ai_summary: aiReview.summary,
        moderation_ai_flags: aiReview.flags,
        moderation_ai_checked_at: now,
      });
    }

    const { data: created, error } = await db
      .from("places")
      .insert(payload)
      .select("id, moderation_status")
      .single();
    if (error) throw new Error(error.message);

    return {
      id: created.id as string,
      status: (created.moderation_status as string | null) ?? moderationStatus,
    };
  });
