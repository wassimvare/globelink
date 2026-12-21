import { createServerFn } from "@tanstack/react-start";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import type { SearchRpcClient } from "./search/catalog-search";
import { buildRuleBasedPlan } from "./planner/planner.server";

const ALLOWED_STYLES = new Set([
  "Équilibré",
  "Aventure",
  "Culture",
  "Chill",
  "Foodie",
  "Nature",
  "Luxe",
  "Backpacker",
  "Romantique",
  "Famille",
]);
const ALLOWED_INTERESTS = new Set([
  "Plages",
  "Randonnée",
  "Street food",
  "Musées",
  "Vie nocturne",
  "Surf",
  "Yoga",
  "Photo",
  "Design",
  "Vin & gastronomie",
  "Îles",
  "Temples",
]);

type Input = {
  destination: string;
  days: number;
  budget: number;
  travelers: number;
  style: string;
  interests?: string;
};

function cleanSingleLine(value: unknown, max: number) {
  return String(value ?? "")
    .normalize("NFKC")
    // eslint-disable-next-line no-control-regex -- prompt delimiters and controls are intentionally removed
    .replace(/[\u0000-\u001F\u007F<>`{}]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, max);
}

export const generateTripPlan = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((data: unknown): Input => {
    const input = data as Partial<Input>;
    const destination = cleanSingleLine(input.destination, 80);
    if (destination.length < 2) throw new Error("Destination invalide");

    const days = Math.trunc(Number(input.days));
    const budget = Math.trunc(Number(input.budget));
    const travelers = Math.trunc(Number(input.travelers) || 1);
    if (!Number.isFinite(days) || days < 1 || days > 60)
      throw new Error("La durée doit être comprise entre 1 et 60 jours.");
    if (!Number.isFinite(budget) || budget < 100 || budget > 100_000)
      throw new Error("Le budget doit être compris entre 100 € et 100 000 €.");
    if (!Number.isFinite(travelers) || travelers < 1 || travelers > 20)
      throw new Error("Le nombre de voyageurs doit être compris entre 1 et 20.");

    const proposedStyle = cleanSingleLine(input.style, 30);
    const style = ALLOWED_STYLES.has(proposedStyle) ? proposedStyle : "Équilibré";
    const interests = cleanSingleLine(input.interests, 240)
      .split(",")
      .map((value) => value.trim())
      .filter((value) => ALLOWED_INTERESTS.has(value))
      .slice(0, 8)
      .join(", ");

    return { destination, days, budget, travelers, style, interests: interests || undefined };
  })
  .handler(async ({ data, context }) => {
    // Plan de départ construit par le planificateur à règles (sans IA ni quota IA).
    const days = Math.min(data.days, 7);
    const query = `${days} jours à ${data.destination} ${data.style} ${data.interests ?? ""}`;
    let result;
    try {
      result = await buildRuleBasedPlan(context.supabase as unknown as SearchRpcClient, {
        query,
        trip: {
          city: data.destination,
          country: null,
          startsOn: null,
          endsOn: null,
          travelers: data.travelers,
          budget: data.budget,
          spent: 0,
          existingForecasts: [],
          entryTitles: [],
          hotelTitle: null,
        },
        requestedDay: null,
      });
    } catch {
      throw new Error("Le planificateur GlobeLink est momentanément indisponible.");
    }
    const note =
      data.days > days
        ? `\n\n_Le plan gratuit couvre les ${days} premiers jours ; GlobeLink+ organise le séjour complet._`
        : "";
    return { plan: `${result.answer}${note}`.slice(0, 20_000), remaining: null };
  });
