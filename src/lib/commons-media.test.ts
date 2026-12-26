import { describe, expect, it } from "vitest";
import {
  commonsFileName,
  commonsImageFromPage,
  isFreeCommonsLicense,
  resolveCommonsPlaceImage,
  type JsonFetcher,
} from "./commons-media";

const page = (license: string, extra: Record<string, unknown> = {}) => ({
  title: "File:Torre de Belém.jpg",
  imageinfo: [
    {
      url: "https://upload.wikimedia.org/wikipedia/commons/a/ab/Torre_de_Bel%C3%A9m.jpg",
      thumburl:
        "https://upload.wikimedia.org/wikipedia/commons/thumb/a/ab/Torre_de_Bel%C3%A9m.jpg/1280px-Torre_de_Bel%C3%A9m.jpg",
      descriptionurl: "https://commons.wikimedia.org/wiki/File:Torre_de_Bel%C3%A9m.jpg",
      extmetadata: {
        Artist: { value: '<a href="//commons.wikimedia.org/wiki/User:Alice">Alice</a>' },
        LicenseShortName: { value: license },
        LicenseUrl: { value: "https://creativecommons.org/licenses/by-sa/4.0" },
        ...extra,
      },
    },
  ],
});

describe("Wikimedia Commons media", () => {
  it("reconnaît les noms de fichiers Commons sous plusieurs formes", () => {
    expect(commonsFileName("File:Tour Eiffel.jpg")).toBe("Tour Eiffel.jpg");
    expect(commonsFileName("https://commons.wikimedia.org/wiki/File:Tour_Eiffel.jpg")).toBe(
      "Tour Eiffel.jpg",
    );
    expect(
      commonsFileName(
        "https://upload.wikimedia.org/wikipedia/commons/thumb/a/ab/Tour_Eiffel.jpg/800px-Tour_Eiffel.jpg",
      ),
    ).toBe("Tour Eiffel.jpg");
    expect(commonsFileName("https://upload.wikimedia.org/wikipedia/fr/a/ab/Logo.png")).toBeNull();
    expect(commonsFileName("Category:Paris")).toBeNull();
    expect(commonsFileName("https://example.com/photo.jpg")).toBeNull();
  });

  it("n'accepte que les licences libres identifiées", () => {
    expect(isFreeCommonsLicense("CC BY-SA 4.0")).toBe(true);
    expect(isFreeCommonsLicense("CC0")).toBe(true);
    expect(isFreeCommonsLicense("Public domain")).toBe(true);
    expect(isFreeCommonsLicense("Fair use")).toBe(false);
    expect(isFreeCommonsLicense("")).toBe(false);
    expect(isFreeCommonsLicense("CC BY-SA 4.0", { NonFree: { value: "true" } })).toBe(false);
  });

  it("garde l'auteur, la licence et le lien de la page de description", () => {
    const image = commonsImageFromPage(page("CC BY-SA 4.0"));
    expect(image?.author).toBe("Alice");
    expect(image?.license).toBe("CC BY-SA 4.0");
    expect(image?.descriptionUrl).toContain("commons.wikimedia.org/wiki/File:");
    expect(image?.attributions[0].label).toBe("Wikimedia Commons · Alice");
    expect(image?.attributions[1]).toEqual({
      label: "CC BY-SA 4.0",
      url: "https://creativecommons.org/licenses/by-sa/4.0",
    });
  });

  it("refuse une image sans licence libre ou hors upload.wikimedia.org", () => {
    expect(commonsImageFromPage(page("All rights reserved"))).toBeNull();
    const external = page("CC0");
    (external.imageinfo[0] as Record<string, unknown>).thumburl = "https://example.com/x.jpg";
    (external.imageinfo[0] as Record<string, unknown>).url = "https://example.com/x.jpg";
    expect(commonsImageFromPage(external)).toBeNull();
    expect(commonsImageFromPage({ title: "File:x.jpg", missing: "" })).toBeNull();
  });

  it("accepte les miniatures servies depuis thumb.wikimedia.org", () => {
    const thumb = page("CC BY-SA 4.0");
    (thumb.imageinfo[0] as Record<string, unknown>).thumburl =
      "https://thumb.wikimedia.org/wikipedia/commons/thumb/a/ab/Torre_de_Bel%C3%A9m.jpg/1280px-Torre_de_Bel%C3%A9m.jpg";
    expect(commonsImageFromPage(thumb)?.url).toMatch(/^https:\/\/thumb\.wikimedia\.org\//);
  });

  it("n'accepte que les hôtes Wikimedia exacts", () => {
    for (const host of [
      "thumb.wikimedia.org.evil.com",
      "evilwikimedia.org",
      "wikimedia.org",
      "maps.wikimedia.org",
    ]) {
      const other = page("CC0");
      (other.imageinfo[0] as Record<string, unknown>).thumburl = `https://${host}/x.jpg`;
      (other.imageinfo[0] as Record<string, unknown>).url = `https://${host}/x.jpg`;
      expect(commonsImageFromPage(other), host).toBeNull();
    }
  });

  it("résout via Wikidata P18 puis Commons, sans autre fournisseur", async () => {
    const calls: string[] = [];
    const fetcher: JsonFetcher = async (url) => {
      calls.push(new URL(url).hostname);
      if (url.includes("wbgetclaims")) {
        return { claims: { P18: [{ mainsnak: { datavalue: { value: "Torre de Belém.jpg" } } }] } };
      }
      if (url.includes("commons.wikimedia.org")) return { query: { pages: { 1: page("CC0") } } };
      return null;
    };
    const image = await resolveCommonsPlaceImage(
      {
        title: "Tour de Belém",
        kind: "activity",
        latitude: 38.69,
        longitude: -9.21,
        wikidata: "Q215087",
      },
      fetcher,
    );
    expect(image?.license).toBe("CC0");
    expect(new Set(calls)).toEqual(new Set(["www.wikidata.org", "commons.wikimedia.org"]));
  });

  it("ne cherche pas par nom en mode rapide et ne renvoie jamais d'image inventée", async () => {
    const calls: string[] = [];
    const fetcher: JsonFetcher = async (url) => {
      calls.push(url);
      return null;
    };
    expect(
      await resolveCommonsPlaceImage(
        { title: "Café inconnu", kind: "restaurant", latitude: 1, longitude: 1, fastOnly: true },
        fetcher,
      ),
    ).toBeNull();
    expect(calls).toEqual([]);
    expect(
      await resolveCommonsPlaceImage(
        { title: "Café inconnu", kind: "restaurant", latitude: 1, longitude: 1 },
        fetcher,
      ),
    ).toBeNull();
  });
});
