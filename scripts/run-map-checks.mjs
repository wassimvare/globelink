import { runNodeSequence } from "./lib/run-node-sequence.mjs";

// Les contrôles v8 à v12 vérifiaient le résolveur photo Google Places, retiré
// par le passage « zéro coût » (docs/zero-cost-search.md). Ils sont remplacés
// par scripts/zero-cost-validate.mjs.
const RETIRED = new Set([8, 9, 10, 11, 12]);

runNodeSequence("GlobeLink map checks", [
  ...Array.from({ length: 15 }, (_, index) => index + 2)
    .filter((version) => !RETIRED.has(version))
    .map((version) => `scripts/map-v${version}-check.mjs`),
  "scripts/zero-cost-validate.mjs",
]);
