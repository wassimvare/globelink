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
