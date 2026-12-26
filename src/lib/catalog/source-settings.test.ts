import { describe, expect, it } from "vitest";
import { validateRssFeed, validateSourceUpdate } from "./source-settings";

describe("réglages des sources ouvertes", () => {
  it("plafonne les quotas", () => {
    expect(
      validateSourceUpdate({ source: "openstreetmap", enabled: true, perRunQuota: 99 }).perRunQuota,
    ).toBe(6);
    expect(validateSourceUpdate({ source: "wikivoyage", perRunQuota: -3 }).perRunQuota).toBe(0);
    expect(() => validateSourceUpdate({ source: "google" })).toThrow(/inconnue/);
  });

  it("n'active MET Norway qu'après acceptation des conditions et avec un contact", () => {
    expect(() =>
      validateSourceUpdate({ source: "met_norway", enabled: true, contact: "ops@example.org" }),
    ).toThrow(/conditions/);
    expect(() =>
      validateSourceUpdate({ source: "met_norway", enabled: true, acceptTerms: true }),
    ).toThrow(/contact/);
    expect(
      validateSourceUpdate({
        source: "met_norway",
        enabled: true,
        acceptTerms: true,
        contact: "https://globelink.example",
      }),
    ).toMatchObject({ enabled: true, contact: "https://globelink.example" });
    expect(() => validateSourceUpdate({ source: "met_norway", contact: "pas un contact" })).toThrow(
      /Contact/,
    );
  });

  it("garde les langues Wikivoyage connues", () => {
    expect(
      validateSourceUpdate({ source: "wikivoyage", languages: ["fr", "de", "fr"] }).languages,
    ).toEqual(["fr"]);
    expect(validateSourceUpdate({ source: "wikivoyage", languages: [] }).languages).toEqual([
      "fr",
      "en",
    ]);
  });

  it("exige un flux HTTPS avec une licence", () => {
    const feed = validateRssFeed({
      url: "https://tourisme.example.org/agenda.xml",
      title: "Agenda",
      license: "Licence Ouverte 2.0",
    });
    expect(feed).toMatchObject({ enabled: false, licenseUrl: null });
    expect(() =>
      validateRssFeed({ url: "http://x.org/a.xml", title: "Agenda", license: "CC BY" }),
    ).toThrow(/HTTPS/);
    expect(() => validateRssFeed({ url: "https://x.org/a.xml", title: "Agenda" })).toThrow(
      /Licence/,
    );
    expect(() =>
      validateRssFeed({ url: "https://user:pw@x.org/a.xml", title: "Agenda", license: "CC BY" }),
    ).toThrow();
  });
});
