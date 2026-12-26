// Contrôle « zéro coût » : GlobeLink doit fonctionner sans Google Places/Maps ni
// Gemini, et les fonctions gratuites ne doivent pas appeler la passerelle IA.
// Voir docs/zero-cost-search.md.
import fs from "node:fs";
import path from "node:path";

const root = new URL("../", import.meta.url);
const rootPath = path.resolve(new URL(".", root).pathname);

function walk(dir, files = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === "node_modules" || entry.name.startsWith(".")) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full, files);
    else if (/\.(ts|tsx|sql|mjs|js|json)$/.test(entry.name)) files.push(full);
  }
  return files;
}

const read = (file) => {
  const full = path.join(rootPath, file);
  return fs.existsSync(full) ? fs.readFileSync(full, "utf8") : null;
};

const results = [];
const check = (label, ok, detail = "") => results.push({ label, ok: !!ok, detail });

// Étape 1 — Google Places/Maps
const forbidden = /googleapis|GOOGLE_PLACES|GOOGLE_MAPS/i;
const offenders = ["src", "supabase"]
  .flatMap((dir) => walk(path.join(rootPath, dir)))
  .filter((file) => forbidden.test(fs.readFileSync(file, "utf8")))
  .map((file) => path.relative(rootPath, file));
check(
  "aucune référence googleapis / GOOGLE_PLACES / GOOGLE_MAPS dans src/ et supabase/",
  offenders.length === 0,
  offenders.join(", "),
);
check(
  "module Google des destinations supprimé",
  !read("src/lib/google-destination-catalog.functions.ts"),
);
const mapTiles = read("src/lib/map-tiles.ts") ?? "";
check(
  "tuiles de carte sans Google",
  !/google/i.test(mapTiles.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "")),
);
check(
  "photos limitées à Wikimedia Commons",
  (read("src/lib/commons-media.ts") ?? "").includes("isFreeCommonsLicense") &&
    !(read("src/lib/place-media.functions.ts") ?? "").includes("openverse"),
);
check(
  "illustration neutre de catégorie sans photo libre",
  (read("src/components/CatalogImage.tsx") ?? "").includes("<CategoryIllustration"),
);
check(
  "exemple .env sans clé Google",
  !/^GOOGLE_(PLACES|MAPS)_API_KEY=/m.test(read("CONFIGURATION_APIS_OFFICIELLES.env.example") ?? ""),
);

// Étape 2 et 3 — aucune fonction gratuite n'appelle la passerelle IA.
const FREE_FUNCTIONS = [
  "src/lib/ai-free.functions.ts",
  "src/routes/api/chat.ts",
  "src/lib/ai-trip.functions.ts",
  "src/lib/ai-pro.functions.ts",
  "src/lib/trip-finalize.functions.ts",
  "src/lib/phase3-intelligence.functions.ts",
  "src/lib/daily-discovery.functions.ts",
  "src/lib/place-moderation.functions.ts",
];
const STAGE = Number(process.env.ZERO_COST_STAGE ?? 4);
if (STAGE >= 2) {
  for (const file of FREE_FUNCTIONS.slice(0, STAGE >= 3 ? FREE_FUNCTIONS.length : 2)) {
    const source = read(file);
    check(
      `${file} n'importe pas ai-gateway.server`,
      source !== null && !/ai-gateway\.server/.test(source),
    );
  }
}
if (STAGE >= 3) {
  const gateway = read("src/lib/ai-gateway.server.ts") ?? "";
  check(
    "passerelle IA derrière AI_PROVIDER_ENABLED (désactivée par défaut)",
    gateway.includes("AI_PROVIDER_ENABLED") && !/gemini/i.test(gateway),
  );
}

if (STAGE >= 4) {
  // Étape 4 — sources ouvertes : connecteurs modulaires, aucune source non
  // commerciale (Open-Meteo), MET Norway coupé tant que ses conditions ne sont
  // pas acceptées, migration réversible.
  const connectors = ["shared", "wikivoyage", "wikidata", "osm", "rss"];
  for (const name of connectors) {
    const file = `supabase/functions/sync-travel-catalog/connectors/${name}.ts`;
    check(`connecteur ${name} présent et testé`, read(file) && read(file.replace(/\.ts$/, ".test.ts")));
  }
  const codeFiles = ["src", "supabase"]
    .flatMap((dir) => walk(path.join(rootPath, dir)))
    .filter((file) => /\.(ts|tsx)$/.test(file));
  const openMeteo = codeFiles
    .filter((file) =>
      /open-meteo\.com/i.test(
        fs
          .readFileSync(file, "utf8")
          .replace(/\/\*[\s\S]*?\*\//g, "")
          .replace(/^\s*\/\/.*$/gm, ""),
      ),
    )
    .map((file) => path.relative(rootPath, file));
  check("aucun appel à Open-Meteo (usage non commercial)", openMeteo.length === 0, openMeteo.join(", "));
  const weather = read("src/lib/weather/weather.server.ts") ?? "";
  check(
    "météo MET Norway coupée sans acceptation des conditions et sans contact",
    weather.includes("terms_accepted_at") && weather.includes("contact"),
  );
  const shared = read("supabase/functions/sync-travel-catalog/connectors/shared.ts") ?? "";
  check("User-Agent identifiable pour le robot de collecte", shared.includes("GlobeLinkCatalogBot"));
  const migration = read("supabase/migrations/20261217120000_zero_cost_open_sources.sql") ?? "";
  check(
    "migration des sources ouvertes idempotente avec rollback",
    /create table if not exists public\.catalog_source_settings/.test(migration) &&
      !!read("supabase/rollback/20261217120000_zero_cost_open_sources.down.sql"),
  );
  check(
    "cron des sources ouvertes décalé de 04:15 et 04:45",
    migration.includes("'25 5 * * *'"),
  );
}

// Photos d'activités (docs/activites-photos.md) : licences réutilisables
// commercialement uniquement, filtres de média, migration réversible et
// installée par le script du Raspberry.
{
  const finder = read("supabase/functions/cache-catalog-media/photo-finder.ts") ?? "";
  check(
    "recherche photo Wikidata/Commons testée (P18, P373, geosearch vérifiée par le nom)",
    /P18/.test(finder) &&
      /P373/.test(finder) &&
      finder.includes("fileMentionsPlace") &&
      !!read("supabase/functions/cache-catalog-media/photo-finder.test.ts"),
  );
  check(
    "photos : taille minimale 640 px et licences NC/ND refusées",
    finder.includes("MIN_IMAGE_WIDTH = 640") && !/by[ -]nc|by[ -]nd/i.test(finder.match(/isAllowedLicense[\s\S]*?\n}/)?.[0] ?? "x"),
  );
  const photos = "20261227120000_catalog_activity_photos";
  const setup = read("scripts/setup-catalog-selfhost.py") ?? "";
  check(
    "migration photos réversible et installée par le script du Raspberry",
    !!read(`supabase/migrations/${photos}.sql`) &&
      !!read(`supabase/rollback/${photos}.down.sql`) &&
      setup.includes(`${photos}.sql`) &&
      // Un nouveau passage du script ne doit pas réinstaller l'ancienne file de photos.
      setup.includes("catalog_photo_coverage()") &&
      setup.includes("drop function if exists public.get_catalog_media_candidates(integer)"),
  );
  const photoMigration = read(`supabase/migrations/${photos}.sql`) ?? "";
  check(
    "passages photo supplémentaires décalés des tâches 04:15, 04:45 et 05:25",
    photoMigration.includes("'45 6,13,20 * * *'") && !/'(15 4|45 4|25 5) /.test(photoMigration),
  );
}

// Connecteur DATAtourisme : désactivé par défaut, clé dans le coffre et en
// en-tête uniquement, photos aux droits ouverts seulement.
{
  const connector = read("supabase/functions/sync-travel-catalog/connectors/datatourisme.ts") ?? "";
  const migration = read("supabase/migrations/20261228120000_datatourisme_connector.sql") ?? "";
  check(
    "connecteur DATAtourisme présent et testé (extrait simulé)",
    !!connector &&
      !!read("supabase/functions/sync-travel-catalog/connectors/datatourisme.test.ts") &&
      !!read("supabase/functions/sync-travel-catalog/datatourisme-run.test.ts"),
  );
  check(
    "DATAtourisme désactivé par défaut, clé dans le coffre (jamais dans le code)",
    /\('datatourisme', false,/.test(migration) &&
      migration.includes("globelink_datatourisme_api_key") &&
      connector.includes('"X-API-Key"') &&
      !/api_key=[A-Za-z0-9]{8,}/.test(connector),
  );
  check(
    "migration DATAtourisme réversible et installée par le script du Raspberry",
    !!read("supabase/rollback/20261228120000_datatourisme_connector.down.sql") &&
      (read("scripts/setup-catalog-selfhost.py") ?? "").includes("20261228120000_datatourisme_connector.sql"),
  );
}

let failed = 0;
for (const result of results) {
  console.log(
    `${result.ok ? "✓" : "✗"} ${result.label}${!result.ok && result.detail ? ` — ${result.detail}` : ""}`,
  );
  if (!result.ok) failed += 1;
}
if (failed) {
  console.error(`\nZéro coût : ${failed} contrôle(s) en échec.`);
  process.exit(1);
}
console.log(`\n✓ Zéro coût : ${results.length}/${results.length} contrôles réussis.`);
