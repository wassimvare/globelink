import { describe, expect, it, vi } from "vitest";
import { loadLocalFirstDestinationCatalog } from "./destination-catalog-loader";

const rows = (kinds = ["activity", "restaurant", "hotel"]) =>
  kinds.flatMap((kind) => [0, 1, 2].map((id) => ({ id: `${kind}-${id}`, kind })));
const normalize = (items: ReturnType<typeof rows>) => [
  ...new Map(items.map((item) => [item.id, item])).values(),
];
describe("destination local-first loading", () => {
  it("n'appelle pas les sources publiques quand la base couvre toutes les catégories", async () => {
    const source = vi.fn();
    expect(
      await loadLocalFirstDestinationCatalog({
        cached: [],
        local: async () => rows(),
        publicSources: [source],
        normalize,
      }),
    ).toHaveLength(9);
    expect(source).not.toHaveBeenCalled();
  });
  it("complète avec les sources publiques gratuites, sans recours payant", async () => {
    const calls: string[] = [];
    const result = await loadLocalFirstDestinationCatalog({
      cached: [],
      local: async () => rows(["activity"]),
      publicSources: [
        async () => {
          calls.push("public");
          return rows(["restaurant"]);
        },
      ],
      normalize,
    });
    expect(calls).toEqual(["public"]);
    // La catégorie hôtel reste vide : aucun service payant n'est appelé en secours.
    expect(result).toHaveLength(6);
  });
  it("garde les résultats locaux partiels quand toutes les sources échouent", async () => {
    const result = await loadLocalFirstDestinationCatalog({
      cached: rows(["activity"]),
      local: async () => {
        throw Error();
      },
      publicSources: [
        async () => {
          throw Error();
        },
      ],
      normalize,
    });
    expect(result).toHaveLength(3);
  });
});
