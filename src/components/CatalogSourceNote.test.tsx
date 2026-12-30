import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { CatalogSourceNote, eventDatesLabel } from "./CatalogSourceNote";
import { catalogItemAttribution } from "@/lib/search/source-attribution";

describe("mention de source des fiches", () => {
  it("affiche source, licence, complément DATAtourisme et crédit photo Wikimedia", () => {
    const html = renderToStaticMarkup(
      <CatalogSourceNote
        attribution={catalogItemAttribution({
          provider: "openstreetmap",
          source_url: "https://www.openstreetmap.org/node/1",
          tags: {
            datatourisme_uri: "https://data.datatourisme.fr/13/abc",
            datatourisme_publisher: "Office de tourisme",
            catalog_image_source: "wikimedia-commons",
            catalog_image_source_url: "https://commons.wikimedia.org/wiki/File:A.jpg",
            catalog_image_license: "CC BY-SA 4.0",
            catalog_image_license_url: "https://creativecommons.org/licenses/by-sa/4.0",
            catalog_image_attribution: "Jane Doe",
          },
        })}
      />,
    );
    expect(html).toContain("OpenStreetMap");
    expect(html).toContain("ODbL 1.0");
    expect(html).toContain("Complété par");
    expect(html).toContain("https://data.datatourisme.fr/13/abc");
    expect(html).toContain("Licence Ouverte 2.0");
    expect(html).toContain("Photo : ");
    expect(html).toContain("Wikimedia Commons");
    expect(html).toContain("Jane Doe");
    expect(html).toContain("https://creativecommons.org/licenses/by-sa/4.0");
  });

  it("crédite une photo DATAtourisme et n'affiche pas de photo sans crédit", () => {
    const withPhoto = renderToStaticMarkup(
      <CatalogSourceNote
        attribution={catalogItemAttribution({
          provider: "datatourisme",
          tags: {
            catalog_image_source: "datatourisme",
            catalog_image_source_url: "https://data.datatourisme.fr/13/abc",
            catalog_image_license: "Licence Ouverte 2.0",
            catalog_image_attribution: "J. Martin",
          },
        })}
      />,
    );
    expect(withPhoto).toMatch(/Photo : .*DATAtourisme.*J\. Martin.*Licence Ouverte 2\.0/);
    const without = renderToStaticMarkup(
      <CatalogSourceNote attribution={catalogItemAttribution({ provider: "datatourisme" })} />,
    );
    expect(without).not.toContain("Photo :");
  });

  it("formate les dates d'événement, ou rien sans date", () => {
    expect(
      eventDatesLabel({
        datatourisme_event_start: "2026-11-27",
        datatourisme_event_end: "2026-12-31",
      }),
    ).toMatch(/27 nov\..*31 déc\. 2026/);
    expect(eventDatesLabel({ datatourisme_event_start: "2026-12-08" })).toMatch(/8 déc\. 2026/);
    expect(eventDatesLabel({})).toBeNull();
  });
});
