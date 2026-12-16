import { describe, expect, it } from "vitest";
import {
  findDuplicates,
  nameSimilarity,
  reviewPlaceByRules,
  suspiciousLinkReasons,
  type PlaceEvidence,
  type PlaceReviewInput,
} from "./place-rules";

const base: PlaceReviewInput = {
  name: "Miradouro da Graça",
  category: "Point de vue",
  country: "Portugal",
  city: "Lisbonne",
  description:
    "Belvédère tranquille au-dessus d'Alfama, très agréable au coucher du soleil avec une petite buvette.",
  lat: 38.7163,
  lng: -9.1316,
  imageUrl: "places/graca.jpg",
};

const found: PlaceEvidence = {
  placeFound: true,
  locationFound: true,
  label: "Miradouro da Graça, Lisboa",
  distanceKm: 0.1,
  provider: "nominatim",
};

const notFound: PlaceEvidence = {
  placeFound: false,
  locationFound: false,
  label: null,
  distanceKm: null,
  provider: "nominatim",
};

describe("modération par règles", () => {
  it("recommande d'accepter une fiche propre et confirmée", () => {
    const review = reviewPlaceByRules(base, found);
    expect(review.status).toBe("ok");
    expect(review.recommendation).toBe("approve");
    expect(review.flags).toContain("recommandation_accepter");
    expect(review.flags).toContain("coordonnees_coherentes");
    expect(review.summary).toMatch(/sans IA/);
    expect(review.summary).toMatch(/décision finale revient à l'administrateur/);
  });

  it("refuse un contenu interdit", () => {
    const review = reviewPlaceByRules(
      { ...base, description: "Vente de drogues et faux papiers, demandez au comptoir." },
      found,
    );
    expect(review.status).toBe("block");
    expect(review.recommendation).toBe("reject");
    expect(review.flags).toContain("contenu_illegal");
    expect(review.score).toBeLessThanOrEqual(25);
  });

  it("ne bloque pas les noms de lieux historiques courants", () => {
    for (const name of ["Place d'Armes", "Musée de l'Armée", "Mémorial de la Shoah"]) {
      const review = reviewPlaceByRules({ ...base, name }, found);
      expect(review.status).not.toBe("block");
    }
  });

  it("envoie en contrôle manuel la publicité, les coordonnées et les données personnelles", () => {
    const ad = reviewPlaceByRules(
      { ...base, description: `${base.description} Code promo sur whatsapp +33 6 12 34 56 78` },
      found,
    );
    expect(ad.status).toBe("review");
    expect(ad.flags).toEqual(expect.arrayContaining(["publicite_abusive", "donnees_personnelles"]));

    const zero = reviewPlaceByRules({ ...base, lat: 0, lng: 0 }, found);
    expect(zero.flags).toContain("coordonnees_nulles");
    expect(zero.status).toBe("review");

    const far = reviewPlaceByRules(base, { ...found, placeFound: false, distanceKm: 320 });
    expect(far.flags).toContain("coordonnees_incoherentes");
    expect(far.recommendation).toBe("manual_review");
  });

  it("repère les liens suspects", () => {
    expect(suspiciousLinkReasons("voir https://bit.ly/abc")).toContain("lien raccourci");
    expect(suspiciousLinkReasons("http://example.com")).toContain("lien non sécurisé (http)");
    expect(suspiciousLinkReasons("https://192.168.1.4/menu")).toContain(
      "adresse IP au lieu d'un domaine",
    );
    expect(suspiciousLinkReasons("https://xn--80ak6aa92e.com")).toContain("domaine en punycode");
    expect(suspiciousLinkReasons("https://user:pass@example.com")).toContain(
      "identifiants dans le lien",
    );
    expect(suspiciousLinkReasons("https://www.visitlisboa.com")).toEqual([]);

    const review = reviewPlaceByRules(
      { ...base, description: `${base.description} https://bit.ly/promo` },
      found,
    );
    expect(review.flags).toContain("lien_suspect");
    expect(review.status).toBe("review");
  });

  it("détecte les doublons proches avec un nom similaire", () => {
    expect(nameSimilarity("Miradouro da Graça", "Miradouro da Graca")).toBe(1);
    const duplicates = findDuplicates(base, [
      { name: "Miradouro da Graca", lat: 38.7165, lng: -9.1318, source: "communaute" },
      { name: "Miradouro da Graça", lat: 38.75, lng: -9.2, source: "catalogue" },
      { name: "Café A Brasileira", lat: 38.7163, lng: -9.1316, source: "catalogue" },
      { name: "Miradouro sans position", lat: null, lng: null, source: "catalogue" },
    ]);
    expect(duplicates).toHaveLength(1);
    expect(duplicates[0].source).toBe("communaute");

    const review = reviewPlaceByRules(base, found, duplicates);
    expect(review.flags).toContain("doublon_probable");
    expect(review.status).toBe("review");

    const catalog = reviewPlaceByRules(base, found, [{ ...duplicates[0], source: "catalogue" }]);
    expect(catalog.flags).toContain("deja_au_catalogue");
  });

  it("reste prudent quand rien n'est confirmé", () => {
    const review = reviewPlaceByRules({ ...base, description: "", imageUrl: null }, notFound);
    expect(review.status).toBe("review");
    expect(review.flags).toEqual(
      expect.arrayContaining(["localisation_a_verifier", "description_courte", "photo_absente"]),
    );
    expect(review.flags.length).toBeLessThanOrEqual(12);
  });
});
