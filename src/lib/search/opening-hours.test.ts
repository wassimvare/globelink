import { describe, expect, it } from "vitest";
import { isOpenAt, openIntervalsOn, parseOpeningHours, timeZoneForPlace } from "./opening-hours";

// Mercredi 16 décembre 2026, 11:30 UTC = 12:30 à Paris (UTC+1).
const WEDNESDAY_NOON_PARIS = new Date("2026-12-16T11:30:00Z");

describe("opening hours", () => {
  it("lit les jours, plages et fermetures", () => {
    const schedule = parseOpeningHours("Mo-Fr 09:00-12:00,14:00-18:00; Sa 10:00-14:00; Su off");
    expect(schedule?.days[0]).toEqual([
      { start: 540, end: 720 },
      { start: 840, end: 1080 },
    ]);
    expect(schedule?.days[5]).toEqual([{ start: 600, end: 840 }]);
    expect(schedule?.days[6]).toEqual([]);
  });

  it("gère 24/7, les plages qui passent minuit et les règles sans jour", () => {
    expect(parseOpeningHours("24/7")?.alwaysOpen).toBe(true);
    expect(openIntervalsOn("18:00-02:00", 2)).toEqual([{ start: 1080, end: 1560 }]);
    // Jeudi 00:30 à Paris : ouvert grâce au créneau de mercredi soir.
    expect(isOpenAt("We 18:00-02:00", new Date("2026-12-16T23:30:00Z"), "Europe/Paris")).toBe(true);
  });

  it("répond inconnu plutôt que de deviner", () => {
    expect(parseOpeningHours("Jan-Mar Mo 10:00-12:00")).toBeNull();
    expect(parseOpeningHours("sunrise-sunset")).toBeNull();
    expect(parseOpeningHours("")).toBeNull();
    expect(isOpenAt("Mo-Su 09:00-18:00", WEDNESDAY_NOON_PARIS, null)).toBeNull();
    expect(isOpenAt("bientôt", WEDNESDAY_NOON_PARIS, "Europe/Paris")).toBeNull();
  });

  it("calcule l'ouverture dans le fuseau du lieu", () => {
    expect(isOpenAt("Mo-Fr 09:00-12:00,14:00-18:00", WEDNESDAY_NOON_PARIS, "Europe/Paris")).toBe(
      false,
    );
    expect(isOpenAt("Mo-Fr 09:00-18:00", WEDNESDAY_NOON_PARIS, "Europe/Paris")).toBe(true);
    expect(isOpenAt("We off", WEDNESDAY_NOON_PARIS, "Europe/Paris")).toBe(false);
    // 11:30 UTC = 20:30 à Tokyo.
    expect(isOpenAt("Mo-Su 10:00-20:00", WEDNESDAY_NOON_PARIS, "Asia/Tokyo")).toBe(false);
  });

  it("trouve un fuseau à partir du pays", () => {
    expect(timeZoneForPlace("Portugal")).toBe("Europe/Lisbon");
    expect(timeZoneForPlace("États-Unis", -122.4)).toBe("America/Los_Angeles");
    expect(timeZoneForPlace("États-Unis")).toBeNull();
    expect(timeZoneForPlace(null)).toBeNull();
  });
});
