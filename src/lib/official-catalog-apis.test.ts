import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  fetchOfficialCatalogRows,
  getOfficialCatalogApiStatusSnapshot,
  OFFICIAL_CATALOG_API_ENV_VARS,
  OFFICIAL_CATALOG_API_VERSION,
} from "./official-catalog-apis.functions";

const API_ENV_NAMES = ["TICKETMASTER_API_KEY"];

describe("official catalog API connectors", () => {
  beforeEach(() => {
    for (const name of API_ENV_NAMES) delete process.env[name];
  });

  afterEach(() => {
    for (const name of API_ENV_NAMES) delete process.env[name];
  });

  it("n'expose plus que Ticketmaster comme fournisseur officiel optionnel", () => {
    expect(OFFICIAL_CATALOG_API_VERSION).toBe("official-catalog-apis-v3-ticketmaster");
    expect(Object.keys(OFFICIAL_CATALOG_API_ENV_VARS)).toEqual(["ticketmaster"]);
    expect(OFFICIAL_CATALOG_API_ENV_VARS.ticketmaster).toContain("TICKETMASTER_API_KEY");
  });

  it("reports missing credentials instead of failing silently", () => {
    const status = getOfficialCatalogApiStatusSnapshot();

    expect(status.version).toBe("official-catalog-apis-v3-ticketmaster");
    expect(status.anyConfigured).toBe(false);
    expect(status.providers.map((provider) => provider.provider)).toEqual(["ticketmaster"]);
    expect(status.missingRequiredEnvVars).toEqual(["TICKETMASTER_API_KEY"]);
  });

  it("does not fail or call providers when no official API key is configured", async () => {
    const rows = await fetchOfficialCatalogRows({
      kinds: ["activity", "hotel", "restaurant"],
      city: "Paris",
      country: "France",
      limit: 20,
    });

    expect(rows).toEqual([]);
  });

  it("n'appelle aucun service réseau pour les hôtels et restaurants", async () => {
    const calls: string[] = [];
    const original = globalThis.fetch;
    globalThis.fetch = (async (url: string) => {
      calls.push(String(url));
      return new Response("{}", { status: 200 });
    }) as typeof fetch;
    try {
      process.env.TICKETMASTER_API_KEY = "test";
      const rows = await fetchOfficialCatalogRows({
        kinds: ["hotel", "restaurant"],
        city: "Lisbonne",
        country: "Portugal",
      });
      expect(rows).toEqual([]);
      expect(calls).toEqual([]);
    } finally {
      globalThis.fetch = original;
    }
  });
});
