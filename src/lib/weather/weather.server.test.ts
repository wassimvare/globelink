import { beforeEach, describe, expect, it, vi } from "vitest";
import { dailyForecastFor, resetWeatherCachesForTests } from "./weather.server";

type Row = Record<string, any>;

function fakeDb(settings: Row | null, cache: Row[] = []) {
  const tables: Record<string, Row[]> = {
    catalog_source_settings: settings ? [settings] : [],
    weather_forecast_cache: cache,
  };
  return {
    tables,
    from(table: string) {
      let filter: [string, unknown] | null = null;
      const query: any = {
        select: () => query,
        eq: (column: string, value: unknown) => ((filter = [column, value]), query),
        maybeSingle: async () => ({
          data: tables[table].find((row) => !filter || row[filter[0]] === filter[1]) ?? null,
          error: null,
        }),
        upsert: async (value: Row) => {
          tables[table] = tables[table]
            .filter((row) => row.cache_key !== value.cache_key)
            .concat(value);
          return { error: null };
        },
      };
      return query;
    },
  };
}

const enabled = {
  source: "met_norway",
  enabled: true,
  terms_accepted_at: "2026-12-01T00:00:00Z",
  config: { contact: "https://globelink.example/contact" },
};

const payload = {
  properties: {
    timeseries: [
      {
        time: "2026-12-02T12:00:00Z",
        data: {
          instant: { details: { air_temperature: 15 } },
          next_1_hours: { summary: { symbol_code: "clearsky_day" } },
        },
      },
    ],
  },
};

const NOW = new Date("2026-12-01T10:00:00Z");
const input = { latitude: 38.7223, longitude: -9.1393, day: "2026-12-02", country: "Portugal" };

describe("météo à la demande", () => {
  beforeEach(() => resetWeatherCachesForTests());

  it("reste coupée tant que les conditions ne sont pas acceptées", async () => {
    const fetcher = vi.fn();
    for (const settings of [
      null,
      { ...enabled, terms_accepted_at: null },
      { ...enabled, config: {} },
    ]) {
      resetWeatherCachesForTests();
      const result = await dailyForecastFor(input, { db: fakeDb(settings), fetcher, now: NOW });
      expect(result.status).toBe("disabled");
    }
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("refuse les dates passées ou trop lointaines sans appel réseau", async () => {
    const fetcher = vi.fn();
    const db = fakeDb(enabled);
    expect(
      (await dailyForecastFor({ ...input, day: "2026-11-20" }, { db, fetcher, now: NOW })).status,
    ).toBe("out_of_range");
    expect(
      (await dailyForecastFor({ ...input, day: "2026-12-20" }, { db, fetcher, now: NOW })).status,
    ).toBe("out_of_range");
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("interroge MET une fois puis sert le cache", async () => {
    const db = fakeDb(enabled);
    const fetcher = vi
      .fn()
      .mockResolvedValue(
        new Response(JSON.stringify(payload), {
          headers: { "Last-Modified": "Tue, 01 Dec 2026 09:00:00 GMT" },
        }),
      );
    const first = await dailyForecastFor(input, { db, fetcher: fetcher as any, now: NOW });
    expect(first).toMatchObject({
      status: "ok",
      weather: { label: "Ensoleillé", temperatureMax: 15 },
    });
    const headers = fetcher.mock.calls[0][1].headers as Record<string, string>;
    expect(headers["User-Agent"]).toBe("GlobeLink/1.0 (https://globelink.example/contact)");
    expect(db.tables.weather_forecast_cache[0]).toMatchObject({ cache_key: "38.72,-9.14" });

    await dailyForecastFor(input, { db, fetcher: fetcher as any, now: NOW });
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it("revalide un cache expiré avec If-Modified-Since (304)", async () => {
    const db = fakeDb(enabled, [
      {
        cache_key: "38.72,-9.14",
        payload,
        expires_at: "2026-12-01T09:00:00Z",
        last_modified: "Mon, 30 Nov 2026 09:00:00 GMT",
      },
    ]);
    const fetcher = vi.fn().mockResolvedValue(new Response(null, { status: 304 }));
    const result = await dailyForecastFor(input, { db, fetcher: fetcher as any, now: NOW });
    expect(result.status).toBe("ok");
    expect((fetcher.mock.calls[0][1].headers as Record<string, string>)["If-Modified-Since"]).toBe(
      "Mon, 30 Nov 2026 09:00:00 GMT",
    );
  });

  it("signale une indisponibilité sans lever d'erreur", async () => {
    const fetcher = vi.fn().mockResolvedValue(new Response("", { status: 429 }));
    const result = await dailyForecastFor(input, {
      db: fakeDb(enabled),
      fetcher: fetcher as any,
      now: NOW,
    });
    expect(result.status).toBe("unavailable");
  });
});
