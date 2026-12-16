import { describe, expect, it, vi } from "vitest";
import { parseTravelQuery } from "./query-parser";
import {
  runCatalogSearch,
  searchRpcArgs,
  type SearchCatalogRow,
  type SearchRpcClient,
} from "./catalog-search";
import { composeSearchAnswer, SEARCH_CAUTION } from "./answer-composer";

const NOW = new Date("2026-12-16T11:30:00Z"); // mercredi 11:30 à Lisbonne

function row(overrides: Partial<SearchCatalogRow>): SearchCatalogRow {
  return {
    id: overrides.title ?? "id",
    provider: "openstreetmap",
    external_id: "node/1",
    kind: "restaurant",
    slug: "slug",
    title: "Tasca do Chico",
    description: null,
    category: "Restaurant",
    city: "Lisbonne",
    country: "Portugal",
    latitude: 38.711,
    longitude: -9.144,
    image_url: null,
    source_url: "https://www.openstreetmap.org/node/1",
    booking_url: null,
    price_text: null,
    opening_hours: "Mo-Su 11:00-23:00",
    tags: { amenity: "restaurant", secret_internal: { nested: true } },
    fetched_at: "2026-12-01T00:00:00Z",
    distance_km: 0.4,
    budget_level: 1,
    quality: 0.5,
    text_rank: 0,
    score: 0.8,
    ...overrides,
  };
}

function fakeClient(responses: SearchCatalogRow[][]) {
  const rpc = vi.fn(async () => ({ data: responses.shift() ?? [], error: null }));
  return { client: { rpc } as unknown as SearchRpcClient, rpc };
}

describe("runCatalogSearch", () => {
  it("transmet ville, point, catégorie et budget à search_catalog", () => {
    const args = searchRpcArgs(parseTravelQuery("resto pas cher à Lisbonne"), null, 8);
    expect(args).toMatchObject({
      p_city: "Lisbonne",
      p_country: null,
      p_kinds: ["restaurant"],
      p_budget_max: 1,
      p_radius_km: 12,
      p_wheelchair: false,
    });
  });

  it("convertit les lignes en fiches sourcées sans fuite de tags internes", async () => {
    const { client } = fakeClient([[row({})]]);
    const outcome = await runCatalogSearch(client, parseTravelQuery("resto à Lisbonne"), {
      now: NOW,
    });
    expect(outcome.hits).toHaveLength(1);
    const hit = outcome.hits[0];
    expect(hit.item.tags).toEqual({ amenity: "restaurant" });
    expect(hit.attribution.license).toBe("ODbL 1.0");
    expect(hit.openNow).toBe(true);
    expect(hit.budgetLevel).toBe(1);
  });

  it("retente sans mots-clés quand rien ne correspond", async () => {
    const { client, rpc } = fakeClient([[], [row({})]]);
    const outcome = await runCatalogSearch(client, parseTravelQuery("ramen à Lisbonne"), {
      now: NOW,
    });
    expect(rpc).toHaveBeenCalledTimes(2);
    expect(outcome.relaxedKeywords).toBe(true);
  });

  it("ne retente pas avec la ville seule : pas de fiches sans rapport", async () => {
    const { client, rpc } = fakeClient([[], [row({})]]);
    const outcome = await runCatalogSearch(client, parseTravelQuery("zorglub à Lisbonne"), {
      now: NOW,
    });
    expect(rpc).toHaveBeenCalledTimes(1);
    expect(outcome.hits).toEqual([]);
  });

  it("« ouvert maintenant » écarte les horaires inconnus et les fermés", async () => {
    const { client } = fakeClient([
      [
        row({ title: "Ouvert" }),
        row({ title: "Inconnu", opening_hours: null }),
        row({ title: "Fermé", opening_hours: "Mo-Su 18:00-23:00" }),
      ],
    ]);
    const outcome = await runCatalogSearch(
      client,
      parseTravelQuery("resto ouvert maintenant à Lisbonne"),
      {
        now: NOW,
      },
    );
    expect(outcome.hits.map((hit) => hit.item.title)).toEqual(["Ouvert"]);
    expect(outcome.unknownHoursSkipped).toBe(1);
  });

  it("avec des enfants, les bars sont écartés", async () => {
    const { client } = fakeClient([
      [row({ title: "Bar", category: "Bar", tags: { amenity: "bar" } }), row({ title: "Parc" })],
    ]);
    const outcome = await runCatalogSearch(
      client,
      parseTravelQuery("sortie en famille à Lisbonne"),
      { now: NOW },
    );
    expect(outcome.hits.map((hit) => hit.item.title)).toEqual(["Parc"]);
  });

  it("signale une indisponibilité du moteur", async () => {
    const client = {
      rpc: async () => ({ data: null, error: { message: "boom" } }),
    } as unknown as SearchRpcClient;
    await expect(runCatalogSearch(client, parseTravelQuery("musée"))).rejects.toThrow(
      "SEARCH_UNAVAILABLE",
    );
  });
});

describe("composeSearchAnswer", () => {
  it("construit un texte court à partir des fiches, avec l'avertissement", async () => {
    const { client } = fakeClient([[row({}), row({ title: "Snack Bica" })]]);
    const parsed = parseTravelQuery("resto pas cher à Lisbonne");
    const answer = composeSearchAnswer(
      parsed,
      await runCatalogSearch(client, parsed, { now: NOW }),
    );
    expect(answer).toContain("restaurants et cafés à Lisbonne");
    expect(answer).toContain("**Tasca do Chico**");
    expect(answer).toContain("source OpenStreetMap");
    expect(answer).toContain("petit budget");
    expect(answer).toContain(SEARCH_CAUTION);
    expect(answer).not.toMatch(/garanti(?!s)/);
  });

  it("propose une piste quand rien n'est trouvé", () => {
    const answer = composeSearchAnswer(parseTravelQuery("musée"), {
      hits: [],
      relaxedKeywords: false,
      unknownHoursSkipped: 0,
    });
    expect(answer).toContain("Précise une ville");
  });
});
