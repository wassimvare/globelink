import { describe, expect, it } from "vitest";
import {
  catalogItemPassesPhase5,
  catalogItemsDescribeSamePlace,
  dedupeVerifiedCatalogItems,
  sanitizeCatalogItem,
} from "./catalog-quality";

const officialRestaurant = {
  id: "thefork-1",
  provider: "thefork",
  external_id: "place-1",
  kind: "restaurant" as const,
  title: "Le Comptoir Lyonnais",
  city: "Lyon",
  country: "France",
  latitude: 45.764,
  longitude: 4.8357,
  image_url: null,
  source_url: "https://www.thefork.fr/restaurant/le-comptoir-lyonnais-r1",
  booking_url: "https://example-restaurant.fr",
  valid_until: null,
  tags: {
    official_source_verified: true,
    strict_official_source_verified: true,
  },
};

describe("Phase 5 catalog quality", () => {
  it("keeps a verified, geolocated official place", () => {
    expect(catalogItemPassesPhase5(officialRestaurant)).toBe(true);
  });

  it("rejects expired persisted inventory", () => {
    expect(
      catalogItemPassesPhase5(
        { ...officialRestaurant, valid_until: "2020-01-01T00:00:00.000Z" },
        Date.parse("2026-01-01T00:00:00.000Z"),
      ),
    ).toBe(false);
  });

  it("detects the same place across providers when name and coordinates match", () => {
    const osm = {
      ...officialRestaurant,
      id: "osm-1",
      provider: "openstreetmap",
      external_id: "123",
      title: "Le Comptoir Lyonnais",
      latitude: 45.76405,
      longitude: 4.83575,
      source_url: "https://www.openstreetmap.org/node/123",
      tags: {},
    };
    expect(catalogItemsDescribeSamePlace(officialRestaurant, osm)).toBe(true);
  });

  it("prefers the stronger official provider when two sources describe the same place", () => {
    const osm = {
      ...officialRestaurant,
      id: "osm-1",
      provider: "openstreetmap",
      external_id: "123",
      source_url: "https://www.openstreetmap.org/node/123",
      booking_url: null,
      tags: {},
    };
    const rows = dedupeVerifiedCatalogItems([osm, officialRestaurant]);
    expect(rows).toHaveLength(1);
    expect(rows[0].provider).toBe("thefork");
  });

  it("does not merge two same-named places that are far apart", () => {
    const paris = {
      ...officialRestaurant,
      id: "paris",
      city: "Paris",
      latitude: 48.8566,
      longitude: 2.3522,
    };
    expect(catalogItemsDescribeSamePlace(officialRestaurant, paris)).toBe(false);
  });

  it("does not merge two branches of the same chain in the same city when coordinates differ", () => {
    const first = {
      ...officialRestaurant,
      id: "burger-king-1",
      title: "Burger King",
      city: "Jakarta",
      country: "Indonésie",
      latitude: -6.1754,
      longitude: 106.8272,
    };
    const second = {
      ...first,
      id: "burger-king-2",
      latitude: -6.2146,
      longitude: 106.8451,
    };
    expect(catalogItemsDescribeSamePlace(first, second)).toBe(false);
  });

  it("can still merge same-named rows by city when one source lacks coordinates", () => {
    const osmWithoutCoordinates = {
      ...officialRestaurant,
      id: "osm-no-coordinates",
      provider: "openstreetmap",
      latitude: null,
      longitude: null,
      source_url: "https://www.openstreetmap.org/node/456",
      tags: {},
    };
    expect(catalogItemsDescribeSamePlace(officialRestaurant, osmWithoutCoordinates)).toBe(true);
  });

  it("removes a generic stock image instead of presenting it as the place", () => {
    const cleaned = sanitizeCatalogItem({
      ...officialRestaurant,
      image_url: "https://images.unsplash.com/photo-123",
      tags: { official_source_verified: true },
    });
    expect(cleaned.image_url).toBeNull();
  });

  it("keeps a verified provider image", () => {
    const bookingHotel = {
      ...officialRestaurant,
      provider: "booking-com",
      kind: "hotel" as const,
      title: "Hotel Globe",
      source_url: "https://www.booking.com/hotel/fr/globe.fr.html",
      booking_url: "https://www.booking.com/hotel/fr/globe.fr.html",
      image_url: "https://cf.bstatic.com/xdata/images/hotel/max1024x768/123.jpg",
      tags: {},
    };
    expect(sanitizeCatalogItem(bookingHotel).image_url).toContain("bstatic.com");
  });
});
