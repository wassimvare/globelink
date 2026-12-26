import { describe, expect, it } from "vitest";
import {
  MET_ATTRIBUTION,
  dailyWeather,
  metCacheExpiry,
  metForecastUrl,
  metSymbol,
  metUserAgent,
} from "./met-norway";

const forecast = {
  properties: {
    timeseries: [
      // 2026-12-02 en heure de Lisbonne (UTC+0 en hiver).
      {
        time: "2026-12-02T08:00:00Z",
        data: {
          instant: { details: { air_temperature: 9 } },
          next_1_hours: { summary: { symbol_code: "fog" }, details: { precipitation_amount: 0 } },
        },
      },
      {
        time: "2026-12-02T12:00:00Z",
        data: {
          instant: { details: { air_temperature: 15.4 } },
          next_1_hours: {
            summary: { symbol_code: "rainshowers_day" },
            details: { precipitation_amount: 1.2 },
          },
        },
      },
      {
        time: "2026-12-02T13:00:00Z",
        data: {
          instant: { details: { air_temperature: 16 } },
          next_1_hours: {
            summary: { symbol_code: "partlycloudy_day" },
            details: { precipitation_amount: 0.3 },
          },
        },
      },
      {
        time: "2026-12-02T18:00:00Z",
        data: {
          instant: { details: { air_temperature: 12 } },
          next_6_hours: {
            summary: { symbol_code: "cloudy" },
            details: { precipitation_amount: 2 },
          },
        },
      },
      {
        time: "2026-12-02T21:00:00Z",
        data: {
          instant: { details: { air_temperature: 11 } },
          next_6_hours: {
            summary: { symbol_code: "cloudy" },
            details: { precipitation_amount: 5 },
          },
        },
      },
      { time: "2026-12-03T00:00:00Z", data: { instant: { details: { air_temperature: 10 } } } },
    ],
  },
};

describe("MET Norway", () => {
  it("arrondit les coordonnées (4 décimales au plus, ici 2 pour le cache)", () => {
    expect(metForecastUrl(38.72231, -9.13938)).toBe(
      "https://api.met.no/weatherapi/locationforecast/2.0/compact?lat=38.72&lon=-9.14",
    );
  });

  it("traduit les symboles", () => {
    expect(metSymbol("clearsky_day").label).toBe("Ensoleillé");
    expect(metSymbol("lightrainshowers_night").label).toBe("Averses");
    expect(metSymbol("inconnu").label).toBe("Variable");
  });

  it("résume une journée sans compter deux fois la pluie", () => {
    const day = dailyWeather(forecast, "2026-12-02", "Europe/Lisbon")!;
    expect(day).toMatchObject({
      temperatureMin: 9,
      temperatureMax: 16,
      label: "Averses",
      precipitationMm: 3.5,
      attribution: MET_ATTRIBUTION,
    });
    expect(dailyWeather(forecast, "2026-12-10", "Europe/Lisbon")).toBeNull();
  });

  it("garde chaque prévision au moins 3 h en cache", () => {
    const now = new Date("2026-12-01T10:00:00Z");
    expect(metCacheExpiry("Tue, 01 Dec 2026 10:30:00 GMT", now).toISOString()).toBe(
      "2026-12-01T13:00:00.000Z",
    );
    expect(metCacheExpiry("Tue, 01 Dec 2026 16:00:00 GMT", now).toISOString()).toBe(
      "2026-12-01T16:00:00.000Z",
    );
    expect(metCacheExpiry(null, now).toISOString()).toBe("2026-12-01T13:00:00.000Z");
  });

  it("identifie l'application dans le User-Agent", () => {
    expect(metUserAgent("https://globelink.example\r\n")).toBe(
      "GlobeLink/1.0 (https://globelink.example)",
    );
  });
});
