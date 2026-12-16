type Kind = "activity" | "restaurant" | "hotel";
const KINDS: Kind[] = ["activity", "restaurant", "hotel"];

/**
 * Chargement « local d'abord » d'une destination : catalogue Supabase local,
 * puis sources publiques gratuites (OpenStreetMap, Wikidata…). Il n'existe plus
 * de dernier recours payant : une catégorie peu fournie reste simplement courte.
 */
export async function loadLocalFirstDestinationCatalog<T extends { kind: string }>(options: {
  cached: T[];
  local: () => Promise<T[]>;
  publicSources: Array<() => Promise<T[]>>;
  normalize: (rows: T[]) => T[];
}): Promise<T[]> {
  const missing = (rows: T[]) =>
    KINDS.filter((kind) => rows.filter((row) => row.kind === kind).length < 3);
  const rows = options.normalize([...(await options.local().catch(() => [])), ...options.cached]);
  if (!missing(rows).length) return rows;
  const results = await Promise.allSettled(options.publicSources.map((source) => source()));
  return options.normalize([
    ...rows,
    ...results.flatMap((result) => (result.status === "fulfilled" ? result.value : [])),
  ]);
}
