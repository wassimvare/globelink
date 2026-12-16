import { describe, expect, it, vi } from "vitest";
import {
  SourceHttpError,
  catalogUserAgent,
  findDuplicate,
  nameSimilarity,
  numberOrNull,
  politeFetch,
  safeHttps,
  validCoordinates,
  websiteUrl,
} from "./shared.ts";

describe("connecteurs : outils communs", () => {
  it("construit un User-Agent identifiable", () => {
    expect(catalogUserAgent("admin@example.org")).toMatch(
      /^GlobeLinkCatalogBot\/1\.0 \(\+admin@example\.org\)$/,
    );
    expect(catalogUserAgent()).toContain("github.com/wassimvare/globelink");
  });

  it("normalise les liens et les nombres", () => {
    expect(safeHttps("javascript:alert(1)")).toBeNull();
    expect(websiteUrl("www.example.pt")).toBe("https://www.example.pt/");
    expect(websiteUrl("http://example.pt/a")).toBe("https://example.pt/a");
    expect(numberOrNull("38,71")).toBe(38.71);
    expect(validCoordinates(0, 0)).toBe(false);
    expect(validCoordinates(38.7, -9.1)).toBe(true);
  });

  it("réessaie une fois sur 429 avec Retry-After court", async () => {
    const fetcher = vi
      .fn()
      .mockResolvedValueOnce(new Response("", { status: 429, headers: { "Retry-After": "2" } }))
      .mockResolvedValueOnce(new Response("ok"));
    const sleep = vi.fn().mockResolvedValue(undefined);
    const response = await politeFetch(fetcher, "https://example.org/x", {
      userAgent: "UA",
      sleep,
    });
    expect(await response.text()).toBe("ok");
    expect(sleep).toHaveBeenCalledWith(2000);
    const headers = fetcher.mock.calls[0][1].headers as Headers;
    expect(headers.get("User-Agent")).toBe("UA");
  });

  it("n'attend pas un Retry-After trop long", async () => {
    const fetcher = vi
      .fn()
      .mockResolvedValue(new Response("", { status: 429, headers: { "Retry-After": "600" } }));
    await expect(
      politeFetch(fetcher, "https://example.org/x", { userAgent: "UA" }),
    ).rejects.toBeInstanceOf(SourceHttpError);
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it("détecte les doublons par nom proche et distance, ou par Wikidata", () => {
    const existing = [
      {
        provider: "openstreetmap",
        external_id: "node/1",
        kind: "activity" as const,
        title: "Torre de Belém",
        latitude: 38.6916,
        longitude: -9.216,
        tags: {},
      },
      {
        provider: "openstreetmap",
        external_id: "way/2",
        kind: "activity" as const,
        title: "Mosteiro dos Jerónimos",
        latitude: 38.6979,
        longitude: -9.2063,
        tags: { wikidata: "Q193441" },
      },
    ];
    const base = {
      provider: "wikivoyage",
      external_id: "fr:1:x",
      kind: "activity" as const,
      tags: {},
    };
    expect(
      findDuplicate(
        { ...base, title: "Torre de Belem", latitude: 38.6917, longitude: -9.2161 },
        existing,
      )?.external_id,
    ).toBe("node/1");
    expect(
      findDuplicate(
        { ...base, title: "Torre de Belem", latitude: 38.75, longitude: -9.1 },
        existing,
      ),
    ).toBeNull();
    expect(
      findDuplicate(
        {
          ...base,
          title: "Monastère",
          latitude: null,
          longitude: null,
          tags: { wikidata: "Q193441" },
        },
        existing,
      )?.external_id,
    ).toBe("way/2");
    expect(nameSimilarity("Café A Brasileira", "Cafe a Brasileira")).toBe(1);
  });
});
