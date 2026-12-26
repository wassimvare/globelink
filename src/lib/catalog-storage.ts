// Rebuild public URLs from the active installation, including after a migration.
// Never trust an arbitrary image host supplied by an upstream place record.

/** Sources des photos copiées dans le stockage, et hôte attendu de leur page source. */
const CACHED_IMAGE_SOURCES: Record<string, RegExp> = {
  "wikimedia-commons": /^commons\.wikimedia\.org$/,
  datatourisme: /(^|\.)datatourisme\.fr$/,
};

/**
 * Licences réutilisables commercialement avec attribution : CC0, CC BY,
 * CC BY-SA, domaine public, Licence Ouverte (Etalab). Rien d'autre.
 */
export function isReusableImageLicense(license: string) {
  const value = license.trim();
  if (/\b(NC|ND)\b|non[- ]?commercial|no[- ]?deriv/i.test(value)) return false;
  return /^(CC(?:-|\s)BY(?:-SA)?(?:[ -]\d|$)|CC0(?:\s|$)|Public domain|Domaine public|PD(?:-|\s|$)|Creative Commons Attribution(?:-Share Alike)?(?:[ -]\d|$)|Licence Ouverte|Open Licen[cs]e|Etalab)/i.test(
    value,
  );
}
export function cachedCatalogImage(
  item: { tags?: Record<string, unknown> | null },
  baseUrl = import.meta.env.VITE_SUPABASE_URL ||
    (typeof process !== "undefined" ? process.env.SUPABASE_URL : "") ||
    "https://hzsfocphpynxoykfkfaj.supabase.co",
): string | null {
  const tags = item.tags ?? {};
  const path = tags.catalog_image_storage_path;
  const origin = CACHED_IMAGE_SOURCES[String(tags.catalog_image_source ?? "")];
  if (tags.catalog_image_status !== "cached" || !origin) return null;
  if (
    typeof path !== "string" ||
    !/^(openstreetmap|wikivoyage|datatourisme)\//.test(path) ||
    path.split("/").some((part) => !part || part === "." || part === "..") ||
    /[\\?#%\u0000-\u001f]/.test(path)
  )
    return null;
  if (!isReusableImageLicense(String(tags.catalog_image_license ?? ""))) return null;
  try {
    const source = new URL(String(tags.catalog_image_source_url ?? ""));
    const base = new URL(baseUrl);
    if (source.protocol !== "https:" || !origin.test(source.hostname)) return null;
    if (base.protocol !== "https:" || base.username || base.password) return null;
    return `${base.origin}${base.pathname.replace(/\/$/, "")}/storage/v1/object/public/catalog-media/${path.split("/").map(encodeURIComponent).join("/")}`;
  } catch {
    return null;
  }
}
