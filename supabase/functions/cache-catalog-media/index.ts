import { catalogMediaPublicUrl, catalogSecretMatches, prepareCatalogRuntime } from "../_shared/catalog-runtime.ts";
import { createClient } from "npm:@supabase/supabase-js@2";
import {
  clean,
  COMMONS_IMAGE_HOSTS,
  createFetchJson,
  datatourismePhoto,
  findCatalogPhoto,
  isRateLimit,
  type PhotoCandidate,
  TemporaryFetchError,
} from "./photo-finder.ts";
import { BlockedAddressError, guardedFetcher } from "../sync-travel-catalog/connectors/network-guard.ts";

type Json = Record<string, unknown>;
type Candidate = PhotoCandidate;

const SUPABASE_URL = Deno.env.get("SUPABASE_URL") ?? "";
const SERVICE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
const USER_AGENT = "GlobeLinkCatalogBot/1.1 (+https://github.com/wassimvare/globelink; photos libres Wikimedia)";
// Le worker Edge auto-hébergé est arrêté au bout d'une minute : marge de sécurité.
const TIME_BUDGET_MS = 45_000;
const fetchJson = createFetchJson(USER_AGENT);
const BUCKET = "catalog-media";
const MAX_BYTES = 8 * 1024 * 1024;
const HEADERS = { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" };

if (!SUPABASE_URL || !SERVICE_KEY) throw new Error("Supabase server secrets are missing");
const db = createClient(SUPABASE_URL, SERVICE_KEY, { auth: { persistSession: false, autoRefreshToken: false } });

function record(value: unknown): Json {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Json : {};
}
function mime(value: unknown): "image/jpeg" | "image/png" | "image/webp" | null {
  const parsed = clean(value, 100).toLowerCase().split(";")[0];
  if (parsed === "image/jpeg" || parsed === "image/png" || parsed === "image/webp") return parsed;
  return null;
}
function ext(contentType: string) {
  return contentType === "image/png" ? "png" : contentType === "image/webp" ? "webp" : "jpg";
}
function isCommonsImageUrl(url: URL) {
  return url.protocol === "https:" && !url.username && !url.password && !url.port && COMMONS_IMAGE_HOSTS.has(url.hostname);
}
async function sha(value: string) {
  const bytes = new TextEncoder().encode(value);
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest)).map((b) => b.toString(16).padStart(2, "0")).join("");
}
async function download(url: string, fallbackMime: "image/jpeg" | "image/png" | "image/webp") {
  const parsed = new URL(url);
  if (!isCommonsImageUrl(parsed)) throw new Error("blocked-image-host");
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 14000);
  try {
    let response: Response;
    try {
      response = await fetch(parsed, { signal: controller.signal, headers: { "User-Agent": USER_AGENT, Accept: "image/webp,image/png,image/jpeg" } });
    } catch {
      throw new TemporaryFetchError("image-network");
    }
    if (response.status === 429 || response.status >= 500) throw new TemporaryFetchError(`image-${response.status}`);
    if (!response.ok) throw new Error(`image-${response.status}`);
    const declared = Number(response.headers.get("content-length") ?? "0");
    if (declared > MAX_BYTES) throw new Error("image-too-large");
    const buffer = await response.arrayBuffer();
    if (!buffer.byteLength || buffer.byteLength > MAX_BYTES) throw new Error("image-too-large");
    return { buffer, contentType: mime(response.headers.get("content-type")) ?? fallbackMime };
  } finally { clearTimeout(timer); }
}
async function mark(candidate: Candidate, status: string, extra: Json = {}, imageUrl?: string) {
  const now = new Date().toISOString();
  const tags = { ...record(candidate.tags), catalog_image_attempted_at: now, catalog_image_status: status, ...extra };
  const patch: Json = { tags };
  if (imageUrl) patch.image_url = imageUrl;
  const { error } = await db.from("external_catalog_items").update(patch).eq("id", candidate.id);
  if (error) throw new Error(error.message);
}
// Photos DATAtourisme : hôtes variés (offices de tourisme), donc garde-fou
// réseau (HTTPS, pas d'adresse privée ni Tailscale, redirections revérifiées).
const openDataFetch = guardedFetcher((url, init) => fetch(url, init));

async function downloadOpenData(url: string) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 14000);
  try {
    let response: Response;
    try {
      response = await openDataFetch(url, { signal: controller.signal, headers: { "User-Agent": USER_AGENT, Accept: "image/webp,image/png,image/jpeg" } });
    } catch (error) {
      if (error instanceof BlockedAddressError) throw new Error("blocked-image-host");
      throw new TemporaryFetchError("image-network");
    }
    if (response.status === 429 || response.status >= 500) throw new TemporaryFetchError(`image-${response.status}`);
    if (!response.ok) throw new Error(`image-${response.status}`);
    const contentType = mime(response.headers.get("content-type"));
    if (!contentType) throw new Error("image-format");
    const declared = Number(response.headers.get("content-length") ?? "0");
    if (declared > MAX_BYTES) throw new Error("image-too-large");
    const buffer = await response.arrayBuffer();
    if (!buffer.byteLength || buffer.byteLength > MAX_BYTES) throw new Error("image-too-large");
    return { buffer, contentType };
  } finally { clearTimeout(timer); }
}

async function storeImage(candidate: Candidate, fileKey: string, image: { buffer: ArrayBuffer; contentType: string }) {
  const fingerprint = (await sha(`${candidate.external_id}|${fileKey}`)).slice(0, 32);
  const safeId = candidate.external_id.replace(/[^a-zA-Z0-9/_-]+/g, "-");
  const folder = candidate.provider === "openstreetmap" ? "openstreetmap" : clean(candidate.provider, 40).replace(/[^a-z0-9-]+/g, "-") || "catalog";
  const path = `${folder}/${safeId}/${fingerprint}.${ext(image.contentType)}`;
  const { error: uploadError } = await db.storage.from(BUCKET).upload(path, image.buffer, { contentType: image.contentType, cacheControl: "31536000", upsert: true });
  if (uploadError) throw new Error(uploadError.message);
  const publicUrl = catalogMediaPublicUrl(path);
  if (!publicUrl.startsWith("https://")) throw new Error("invalid-public-url");
  return { path, publicUrl };
}

async function processOpenData(candidate: Candidate) {
  const photo = datatourismePhoto(candidate.tags);
  if (!photo) return null;
  let image: { buffer: ArrayBuffer; contentType: string };
  try {
    image = await downloadOpenData(photo.imageUrl);
  } catch (error) {
    if (error instanceof TemporaryFetchError) throw error;
    return null; // photo inutilisable : on cherche une photo Wikimedia à la place
  }
  const { path, publicUrl } = await storeImage(candidate, photo.imageUrl, image);
  await mark(candidate, "cached", {
    catalog_image_storage_path: path,
    catalog_image_source: "datatourisme",
    catalog_image_source_url: photo.sourcePageUrl,
    catalog_image_file: null,
    catalog_image_license: photo.license,
    catalog_image_license_url: photo.licenseUrl,
    catalog_image_attribution: clean(photo.attribution, 600),
    catalog_image_method: "datatourisme",
    catalog_image_reason: null,
    catalog_image_error: null,
    catalog_image_cached_at: new Date().toISOString(),
  }, publicUrl);
  return "datatourisme" as const;
}

async function processOne(candidate: Candidate, storeOpenData: boolean) {
  if (storeOpenData) {
    const stored = await processOpenData(candidate);
    if (stored) return stored;
  }
  catalogMediaPublicUrl("openstreetmap/preflight.jpg");
  const found = await findCatalogPhoto(candidate, fetchJson);
  if (!found.photo) {
    const status = found.reason === "license-or-media-rejected" ? "license-or-media-rejected" : "no-reusable-source";
    await mark(candidate, status, {
      catalog_image_reason: found.reason,
      ...(found.candidateFile ? { catalog_image_candidate_file: clean(found.candidateFile, 700) } : {}),
      ...(found.wikidataId ? { catalog_image_wikidata: found.wikidataId } : {}),
    });
    return null;
  }
  const info = found.photo;
  const image = await download(info.imageUrl, info.contentType);
  const { path, publicUrl } = await storeImage(candidate, info.fileName, image);
  await mark(candidate, "cached", {
    catalog_image_storage_path: path,
    catalog_image_source: "wikimedia-commons",
    catalog_image_source_url: info.sourcePageUrl,
    catalog_image_file: clean(info.fileName, 400),
    catalog_image_license: info.license,
    catalog_image_license_url: info.licenseUrl,
    catalog_image_attribution: clean(info.attribution, 600),
    catalog_image_method: info.method,
    catalog_image_reason: null,
    catalog_image_error: null,
    ...(info.wikidataId ? { catalog_image_wikidata: info.wikidataId } : {}),
    catalog_image_cached_at: new Date().toISOString(),
  }, publicUrl);
  return info.method;
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: HEADERS });
  if (req.method !== "POST") return new Response(JSON.stringify({ error: "POST required" }), { status: 405, headers: HEADERS });
  await prepareCatalogRuntime(db);
  if (!catalogSecretMatches(req.headers.get("x-catalog-sync-secret"))) return new Response(JSON.stringify({ error: "Unauthorized" }), { status: 401, headers: HEADERS });
  let limit = 60;
  try { const body = record(await req.json()); limit = Math.min(150, Math.max(1, Math.trunc(Number(body.limit ?? 60)) || 60)); } catch { /* default */ }
  const { data, error } = await db.rpc("get_catalog_media_candidates", { p_limit: limit });
  if (error) return new Response(JSON.stringify({ error: error.message }), { status: 500, headers: HEADERS });
  const candidates = (data ?? []) as Candidate[];
  // Stockage des photos DATAtourisme : coupé tant que l'admin ne l'active pas.
  const { data: dtSetting } = await db.from("catalog_source_settings").select("config").eq("source", "datatourisme").maybeSingle();
  const storeOpenData = record(record(dtSetting).config).store_photos === true;
  const started = Date.now();
  let processed = 0;
  let cached = 0, skipped = 0, failed = 0;
  let rateLimited = false;
  const errors: Json[] = [];
  const methods: Record<string, number> = {};
  for (const candidate of candidates) {
    if (Date.now() - started > TIME_BUDGET_MS) break;
    processed += 1;
    try {
      const method = await processOne(candidate, storeOpenData);
      if (method) {
        cached += 1;
        methods[method] = (methods[method] ?? 0) + 1;
      } else skipped += 1;
    }
    catch (error) {
      failed += 1;
      const message = clean(error instanceof Error ? error.message : error, 300) || "unknown-error";
      errors.push({ id: candidate.id, title: clean(candidate.title, 180), message });
      // Panne réseau, 429, 5xx : nouvel essai sous 24 h (au lieu de 30 jours).
      const temporary = error instanceof TemporaryFetchError;
      try { await mark(candidate, "error", { catalog_image_error: message, catalog_image_reason: temporary ? "temporary-error" : "error" }); } catch { /* continue */ }
      // Limite de débit (429, 503, maxlag) : on arrête le lot au lieu d'insister,
      // pour ne pas faire bloquer l'adresse du Raspberry. Reprise à la prochaine tâche.
      if (temporary && isRateLimit(message)) {
        rateLimited = true;
        break;
      }
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  return new Response(JSON.stringify({ ok: failed === 0 || cached > 0 || rateLimited, rateLimited, processed, remaining: candidates.length - processed, cached, skipped, failed, methods, errors: errors.slice(0, 20), googlePlacesStored: false }), { status: failed > 0 && cached === 0 && !rateLimited ? 502 : 200, headers: HEADERS });
});
