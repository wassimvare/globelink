/**
 * Tuiles de carte gratuites, sans clé ni service Google.
 *
 * Par défaut : serveur communautaire tile.openstreetmap.org, utilisable par une
 * application commerciale à condition de respecter la politique d'usage
 * (https://operations.osmfoundation.org/policies/tiles/) : attribution visible,
 * Referer envoyé par le navigateur, pas de préchargement massif, cache HTTP
 * respecté, pas de téléchargement hors ligne. Ce serveur n'est pas garanti et
 * peut bloquer un usage jugé trop lourd.
 *
 * Quand le trafic augmente, définir VITE_MAP_TILE_URL et VITE_MAP_TILE_ATTRIBUTION
 * vers un autre fournisseur compatible (voir docs/zero-cost-search.md) sans
 * modifier le code.
 */
const env = (import.meta as { env?: Record<string, string | undefined> }).env ?? {};

export const OSM_TILE_URL = "https://tile.openstreetmap.org/{z}/{x}/{y}.png";
export const OSM_TILE_ATTRIBUTION =
  '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors (ODbL)';

export function resolveMapTileConfig(source: Record<string, string | undefined> = env) {
  const custom = (source.VITE_MAP_TILE_URL ?? "").trim();
  const valid =
    /^https:\/\/[^\s]+\{z\}[^\s]*\{x\}[^\s]*\{y\}/.test(custom) &&
    !/api[_-]?key|access[_-]?token|[?&]key=/i.test(custom);
  const maxZoom = Number(source.VITE_MAP_TILE_MAX_ZOOM);
  return {
    url: valid ? custom : OSM_TILE_URL,
    attribution: valid
      ? (source.VITE_MAP_TILE_ATTRIBUTION ?? "").trim() || OSM_TILE_ATTRIBUTION
      : OSM_TILE_ATTRIBUTION,
    maxZoom: Number.isInteger(maxZoom) && maxZoom >= 10 && maxZoom <= 20 ? maxZoom : 19,
  };
}

const config = resolveMapTileConfig();

export const MAP_TILE_URL = config.url;
export const MAP_TILE_ATTRIBUTION = config.attribution;
export const MAP_TILE_MAX_ZOOM = config.maxZoom;
/** Options Leaflet sobres : peu de tuiles hors écran, pas de rafale au zoom. */
export const MAP_TILE_POLICY_OPTIONS = { keepBuffer: 1, updateWhenZooming: false } as const;
