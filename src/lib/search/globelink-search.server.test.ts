import { describe, expect, it, vi } from "vitest";
import { allowSearchRequest, answerGlobeLinkSearch } from "./globelink-search.server";
import type { SearchRpcClient } from "./catalog-search";

describe("answerGlobeLinkSearch", () => {
  it("reprend la ville de la question précédente", async () => {
    const rpc = vi.fn(async (_fn: string, _args: Record<string, unknown>) => ({
      data: [],
      error: null,
    }));
    const result = await answerGlobeLinkSearch(
      { rpc } as unknown as SearchRpcClient,
      "et des musées ?",
      {
        history: [{ role: "user", content: "resto pas cher à Lisbonne" }],
      },
    );
    expect(result.city).toBe("Lisbonne");
    expect(rpc.mock.calls[0][1]).toMatchObject({ p_city: "Lisbonne", p_themes: ["culture"] });
  });

  it("oriente vers le planificateur pour un programme complet", async () => {
    const rpc = vi.fn(async (_fn: string, _args: Record<string, unknown>) => ({
      data: [],
      error: null,
    }));
    const result = await answerGlobeLinkSearch(
      { rpc } as unknown as SearchRpcClient,
      "programme complet jour par jour à Rome",
    );
    expect(result.upgradeRecommended).toBe(true);
    expect(result.answer).toContain("planificateur GlobeLink IA+");
  });
});

describe("allowSearchRequest", () => {
  it("limite les rafales par minute", () => {
    const now = 1_000_000;
    for (let index = 0; index < 3; index += 1) expect(allowSearchRequest("k", 3, now)).toBe(true);
    expect(allowSearchRequest("k", 3, now)).toBe(false);
    expect(allowSearchRequest("k", 3, now + 61_000)).toBe(true);
  });
});
