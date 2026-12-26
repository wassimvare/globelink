// Configuration du catalogue : secret de synchronisation et adresse publique.
//
// Ordre de recherche :
// 1. variables d'environnement (Supabase géré, ou Coolify) ;
// 2. fichier catalog-runtime.json écrit hors Git par le script d'installation ;
// 3. coffre Vault de la base, via la fonction SQL catalog_runtime_config()
//    réservée à service_role. Indispensable quand Edge Runtime n'embarque pas
//    le fichier JSON avec la fonction (secret vide => HTTP 401 partout).

let local: Record<string, string> = {};
try {
  local = JSON.parse(Deno.readTextFileSync(new URL("./catalog-runtime.json", import.meta.url)));
} catch {
  /* Fichier absent ou non embarqué : on passera par le coffre. */
}

type RpcClient = {
  rpc: (
    fn: string,
    args?: Record<string, unknown>,
  ) => PromiseLike<{ data: unknown; error: unknown }>;
};

let syncSecret = Deno.env.get("CATALOG_SYNC_SECRET") || local.syncSecret || "";
let publicUrl =
  local.publicUrl || Deno.env.get("SUPABASE_PUBLIC_URL") || Deno.env.get("API_EXTERNAL_URL") || "";
const internalUrl = Deno.env.get("SUPABASE_URL") || "";
let vaultLoaded = false;

function isPublicHttps(value: string) {
  try {
    const url = new URL(value);
    return url.protocol === "https:" && !url.username && !url.password;
  } catch {
    return false;
  }
}

/**
 * À appeler au début de chaque requête. Ne consulte le coffre que si le
 * secret ou l'adresse publique HTTPS manquent ; le résultat est gardé tant
 * que la fonction reste chargée.
 */
export async function prepareCatalogRuntime(db: RpcClient): Promise<void> {
  if (vaultLoaded || (syncSecret && isPublicHttps(publicUrl))) return;
  try {
    const { data, error } = await db.rpc("catalog_runtime_config");
    if (error || !data || typeof data !== "object") return;
    const values = data as Record<string, unknown>;
    if (!syncSecret && typeof values.syncSecret === "string") syncSecret = values.syncSecret;
    if (!isPublicHttps(publicUrl) && typeof values.publicUrl === "string")
      publicUrl = values.publicUrl;
    vaultLoaded = true;
  } catch {
    /* Base indisponible : la requête sera refusée faute de secret. */
  }
}

export function getCatalogSyncSecret(): string {
  return syncSecret;
}

/** Comparaison à durée constante du secret fourni par l'appelant. */
export function catalogSecretMatches(supplied: string | null | undefined): boolean {
  const expected = syncSecret;
  const given = supplied ?? "";
  if (expected.length < 24 || given.length !== expected.length) return false;
  let diff = 0;
  for (let index = 0; index < expected.length; index += 1) {
    diff |= expected.charCodeAt(index) ^ given.charCodeAt(index);
  }
  return diff === 0;
}

export function catalogMediaPublicUrl(path: string): string {
  const base = new URL(publicUrl || internalUrl);
  if (base.protocol !== "https:" || base.username || base.password)
    throw new Error("SUPABASE_PUBLIC_URL must be public HTTPS");
  return `${base.origin}${base.pathname.replace(/\/$/, "")}/storage/v1/object/public/catalog-media/${path.split("/").map(encodeURIComponent).join("/")}`;
}
