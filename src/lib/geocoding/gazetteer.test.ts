import { describe, expect, it } from "vitest";
import { localCityPoint } from "./gazetteer";

describe("gazetteer local", () => {
  it("retrouve une grande ville connue", () => {
    const lisbon = localCityPoint("Lisbonne", "Portugal");
    expect(lisbon?.lat).toBeCloseTo(38.72, 1);
    expect(lisbon?.lng).toBeCloseTo(-9.14, 1);
  });
  it("refuse une ville inconnue ou un pays incohérent", () => {
    expect(localCityPoint("Trifouillis-les-Oies", "France")).toBeNull();
    expect(localCityPoint("Lisbonne", "Japon")).toBeNull();
    expect(localCityPoint("")).toBeNull();
  });
});
