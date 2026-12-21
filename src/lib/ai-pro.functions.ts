import { createServerFn } from "@tanstack/react-start";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import {
  buildAiPlusApplicationPreview,
  parseAiPlusBudgetForecasts,
  splitAiPlusProgramByDay,
} from "@/features/ai/phase7-actions";
import {
  JOURNAL_SELECTION_TITLE_PREFIX,
  parseDayProgram,
  parseProgramOption,
} from "@/features/travel/day-program";
import {
  buildProgramBudgetSelection,
  recalculateForecastFromSelections,
} from "@/features/travel/program-selection-budget";
import { publicAppOrigin } from "./auth-redirects";
import { enrichAiPlusPricePlaceholders } from "./travel-price-estimates";
import {
  evaluateAiPlusBudgetWithExisting,
  resolveAiPlusRequestedDay,
} from "@/features/ai/single-day-plan";
import type { SearchRpcClient } from "./search/catalog-search";
import {
  buildDepartureChecklist,
  buildRuleBasedPlan,
  buildRuleBasedResearch,
  type PlannerTripContext,
  type RuleBasedProAnswer,
} from "./planner/planner.server";

const PRO_REQUESTS_PER_DAY = 250;
const MAX_QUERY_LENGTH = 3_000;
const MAX_SAVED_CONTENT_LENGTH = 96_000;
const FULL_PLAN_MAX_DAYS = 60;
const ALLOWED_MODES = new Set(["research", "compare", "plan", "safety"]);

type ProMessage = { role: "user" | "assistant"; content: string };
type ProInput = { query: string; mode?: string; history?: ProMessage[]; tripId?: string };

type TripSummary = {
  id: string;
  title: string;
  city: string | null;
  country: string | null;
  budget: number | null;
  spent: number;
  remainingBudget: number | null;
  existingForecasts: { day: string | null; amount: number }[];
  startsOn: string | null;
  endsOn: string | null;
  travelers: number;
  entryCount: number;
  dayCount: number;
};

function cleanText(value: unknown, max: number) {
  return (
    String(value ?? "")
      .normalize("NFKC")
      // eslint-disable-next-line no-control-regex -- non-printable user input is intentionally removed
      .replace(/[\u0000-\u001F\u007F]/g, " ")
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, max)
  );
}

function utcDayBounds() {
  const now = new Date();
  const start = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  const end = new Date(start.getTime() + 86_400_000);
  return { start: start.toISOString(), end: end.toISOString() };
}

function subscriptionIsActive(
  subscription: { status?: string | null; current_period_end?: string | null } | null | undefined,
  now = new Date(),
) {
  if (!subscription || !["active", "trialing"].includes(String(subscription.status))) return false;
  return (
    !subscription.current_period_end ||
    new Date(subscription.current_period_end).getTime() > now.getTime()
  );
}

function stripLegacyAiPlusBlocks(value: unknown) {
  const text = String(value ?? "");
  const marker = text.search(/\n*---\n##\s*✨\s*IA\+\s*·/i);
  return (marker >= 0 ? text.slice(0, marker) : text).trim();
}

function isInternalAiEntry(entry: { title?: unknown; kind?: unknown }) {
  const title = String(entry.title ?? "");
  return (
    entry.kind === "note" &&
    (/^IA\+\s*·/i.test(title) || title.startsWith(JOURNAL_SELECTION_TITLE_PREFIX))
  );
}

async function readEntitlement(db: any, userId: string, now = new Date()) {
  const [{ data: profile }, { data: subscription }, { data: roles }] = await Promise.all([
    db.from("profiles").select("ai_access, ai_daily_limit").eq("id", userId).maybeSingle(),
    db
      .from("ai_subscriptions")
      .select("status, current_period_end")
      .eq("user_id", userId)
      .maybeSingle(),
    db.from("user_roles").select("role").eq("user_id", userId),
  ]);
  const isStaff = (roles ?? []).some((row: { role?: string }) =>
    ["admin", "moderator"].includes(String(row.role)),
  );
  const access = String(profile?.ai_access || "free");
  const subscribed = subscriptionIsActive(subscription, now);
  return {
    profile,
    subscription,
    isStaff,
    access,
    subscribed,
    entitled: access !== "disabled" && (subscribed || isStaff),
  };
}

async function loadConnectedTrip(
  db: any,
  userId: string,
  tripId?: string,
): Promise<{
  digest: string;
  summary: TripSummary | null;
  entryTitles: string[];
  hotelTitle: string | null;
}> {
  let tripRequest = db
    .from("trips")
    .select("id, title, city, country, budget, starts_on, ends_on, status, notes, travelers")
    .eq("user_id", userId);
  if (tripId) tripRequest = tripRequest.eq("id", tripId);
  const { data: trip, error: tripError } = await tripRequest
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();

  if (tripError) throw tripError;
  if (!trip?.id) {
    return {
      summary: null,
      entryTitles: [],
      hotelTitle: null,
      digest:
        "Aucun voyage n'est encore enregistré dans le carnet. Propose une réponse complète mais invite l'utilisateur à enregistrer un voyage pour activer le contexte carnet connecté.",
    };
  }

  const [entriesResult, expensesResult, daysResult] = await Promise.all([
    db
      .from("trip_entries")
      .select(
        "id, kind, title, city, country, notes, visited_on, rating, price_level, position, updated_at",
      )
      .eq("trip_id", trip.id)
      .order("visited_on", { ascending: true })
      .order("position", { ascending: true })
      .limit(120),
    db
      .from("trip_expenses")
      .select("label, amount, category, spent_on")
      .eq("trip_id", trip.id)
      .order("spent_on", { ascending: true })
      .limit(1_000),
    db
      .from("trip_days")
      .select("day_date, headline, notes, weather_icon, weather_temp, mood")
      .eq("trip_id", trip.id)
      .order("day_date", { ascending: true })
      .limit(FULL_PLAN_MAX_DAYS),
  ]);

  if (entriesResult.error) throw entriesResult.error;
  if (expensesResult.error) throw expensesResult.error;
  if (daysResult.error) throw daysResult.error;

  const entries = entriesResult.data ?? [];
  const userEntries = entries.filter((entry: any) => !isInternalAiEntry(entry));
  const programEntries = entries.filter(
    (entry: any) =>
      entry.kind === "note" &&
      /^IA\+\s*·\s*Jour\s+\d+/i.test(String(entry.title ?? "")) &&
      !!entry.visited_on,
  );
  const expenses = expensesResult.data ?? [];
  const days = daysResult.data ?? [];
  const actualExpenses = expenses.filter((item: any) => item.category !== "Prévision IA+");
  const forecastExpenses = expenses.filter((item: any) => item.category === "Prévision IA+");
  const spent = actualExpenses.reduce(
    (sum: number, item: any) => sum + Number(item.amount || 0),
    0,
  );
  const budget = Number.isFinite(Number(trip.budget)) ? Number(trip.budget) : null;
  const remainingBudget = budget === null ? null : Math.max(0, budget - spent);
  const travelers =
    Number.isFinite(Number(trip.travelers)) && Number(trip.travelers) > 0
      ? Math.min(50, Math.max(1, Math.round(Number(trip.travelers))))
      : 1;

  const dayLines = days.map((day: any) => {
    const sameDayEntries = userEntries
      .filter((entry: any) => entry.visited_on === day.day_date)
      .slice(0, 6)
      .map((entry: any) => `${entry.kind}: ${cleanText(entry.title, 120)}`)
      .join(" · ");
    const sameDayPrograms = programEntries
      .filter((entry: any) => entry.visited_on === day.day_date)
      .sort(
        (left: any, right: any) =>
          Date.parse(String(right.updated_at || "")) - Date.parse(String(left.updated_at || "")),
      );
    const currentProgram = sameDayPrograms[0]?.notes
      ? cleanText(sameDayPrograms[0].notes, 900)
      : "";
    const sameDayExpenses = actualExpenses
      .filter((expense: any) => expense.spent_on === day.day_date)
      .reduce((sum: number, expense: any) => sum + Number(expense.amount || 0), 0);
    const sameDayForecast = forecastExpenses
      .filter((expense: any) => expense.spent_on === day.day_date)
      .reduce((sum: number, expense: any) => sum + Number(expense.amount || 0), 0);
    return `- ${day.day_date}${day.headline ? ` — ${cleanText(day.headline, 120)}` : ""}${currentProgram ? ` | programme actuel: ${currentProgram}` : ""}${sameDayEntries ? ` | ajouts utilisateur: ${sameDayEntries}` : ""}${sameDayExpenses ? ` | dépenses réelles: ${sameDayExpenses.toFixed(0)} €` : ""}${sameDayForecast ? ` | prévision GlobeLink+: ${sameDayForecast.toFixed(0)} €` : ""}${day.notes ? ` | notes: ${cleanText(day.notes, 180)}` : ""}`;
  });

  const undatedEntries = userEntries
    .filter((entry: any) => !entry.visited_on)
    .slice(0, 8)
    .map((entry: any) => `- ${entry.kind}: ${cleanText(entry.title, 120)}`);
  const manualNotes = stripLegacyAiPlusBlocks(trip.notes);

  const digest = [
    `Voyage: ${cleanText(trip.title, 180)}`,
    `Destination: ${[trip.city, trip.country].filter(Boolean).join(", ") || "non précisée"}`,
    `Dates: ${trip.starts_on || "?"} → ${trip.ends_on || "?"}`,
    `Voyageurs: ${travelers}`,
    `Statut: ${trip.status || "planned"}`,
    `Budget: ${budget === null ? "non renseigné" : `${budget.toFixed(0)} €`}`,
    `Dépenses déjà enregistrées: ${spent.toFixed(0)} €`,
    `Reste budgétaire estimé: ${remainingBudget === null ? "non calculable" : `${remainingBudget.toFixed(0)} €`}`,
    manualNotes ? `Notes générales utilisateur: ${cleanText(manualNotes, 1_000)}` : "",
    dayLines.length
      ? `Journées du carnet:\n${dayLines.join("\n")}`
      : "Aucune journée détaillée enregistrée.",
    undatedEntries.length ? `Éléments sans date:\n${undatedEntries.join("\n")}` : "",
  ]
    .filter(Boolean)
    .join("\n")
    .slice(0, 24_000);

  return {
    digest,
    entryTitles: userEntries
      .map((entry: any) => cleanText(entry.title, 160))
      .filter(Boolean)
      .slice(0, 120),
    hotelTitle:
      cleanText(userEntries.find((entry: any) => entry.kind === "hotel")?.title, 160) || null,
    summary: {
      id: String(trip.id),
      title: String(trip.title || "Voyage"),
      city: trip.city ?? null,
      country: trip.country ?? null,
      budget,
      spent,
      remainingBudget,
      existingForecasts: forecastExpenses.map((item: any) => ({ day: item.spent_on ?? null, amount: Number(item.amount || 0) })),
      startsOn: trip.starts_on ?? null,
      endsOn: trip.ends_on ?? null,
      travelers,
      entryCount: userEntries.length,
      dayCount: days.length,
    },
  };
}

export const getAiProEntitlement = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    const entitlement = await readEntitlement(context.supabase as any, context.userId);
    return {
      entitled: entitlement.entitled,
      subscribed: entitlement.subscribed,
      isStaff: entitlement.isStaff,
      status: entitlement.subscription?.status ?? "inactive",
      currentPeriodEnd: entitlement.subscription?.current_period_end ?? null,
    };
  });

export const askGlobeLinkPro = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((input: unknown): ProInput => {
    const data = input as Partial<ProInput>;
    const query = cleanText(data.query, MAX_QUERY_LENGTH);
    if (query.length < 4) throw new Error("Décris un peu plus précisément ta demande.");
    const mode = ALLOWED_MODES.has(String(data.mode)) ? String(data.mode) : "research";
    const history = Array.isArray(data.history)
      ? data.history.slice(-6).flatMap((raw) => {
          if (!raw || (raw.role !== "user" && raw.role !== "assistant")) return [];
          const content = cleanText(raw.content, raw.role === "assistant" ? 3_000 : 1_800);
          return content ? [{ role: raw.role, content } as ProMessage] : [];
        })
      : [];
    const historySize = history.reduce((total, message) => total + message.content.length, 0);
    if (historySize > 10_000)
      throw new Error("La conversation est trop longue. Démarre une nouvelle recherche.");
    const tripId = cleanText(data.tripId, 80) || undefined;
    return { query, mode, history, tripId };
  })
  .handler(async ({ data, context }) => {
    const { supabase, userId } = context;
    // GlobeLink+ zéro coût : planificateur à règles et moteur de recherche PostgreSQL.
    // Aucun modèle d'IA, aucune recherche web payante, aucune clé externe.
    const db = supabase as any;
    const now = new Date();
    const { start, end } = utcDayBounds();

    const entitlement = await readEntitlement(db, userId, now);
    if (entitlement.access === "disabled")
      throw new Error("L'accès à GlobeLink+ est désactivé pour ce compte.");
    if (!entitlement.entitled) throw new Error("AI_PRO_SUBSCRIPTION_REQUIRED");

    const configuredLimit = Number(entitlement.profile?.ai_daily_limit);
    const dailyLimit =
      Number.isFinite(configuredLimit) && configuredLimit > 0
        ? Math.min(1_000, Math.trunc(configuredLimit))
        : PRO_REQUESTS_PER_DAY;

    const [{ count, error: usageError }, connectedTrip] = await Promise.all([
      db
        .from("ai_usage")
        .select("id", { count: "exact", head: true })
        .eq("user_id", userId)
        .eq("feature", "ai_pro")
        .gte("created_at", start)
        .lt("created_at", end),
      loadConnectedTrip(db, userId, data.tripId),
    ]);
    const meteringAvailable = !usageError;
    const usageToday = Number(count ?? 0);
    if (meteringAvailable && usageToday >= dailyLimit) throw new Error("AI_DAILY_LIMIT");

    const summary = connectedTrip.summary;
    const plannerTrip: PlannerTripContext | null = summary
      ? {
          city: summary.city,
          country: summary.country,
          startsOn: summary.startsOn,
          endsOn: summary.endsOn,
          travelers: summary.travelers,
          budget: summary.budget,
          spent: summary.spent,
          existingForecasts: summary.existingForecasts,
          entryTitles: connectedTrip.entryTitles,
          hotelTitle: connectedTrip.hotelTitle,
        }
      : null;
    const requestedDay =
      data.mode === "plan"
        ? resolveAiPlusRequestedDay(data.query, summary?.startsOn, summary?.endsOn)
        : null;
    const client = supabase as unknown as SearchRpcClient;

    let result: RuleBasedProAnswer;
    try {
      if (data.mode === "plan")
        result = await buildRuleBasedPlan(client, {
          query: data.query,
          trip: plannerTrip,
          requestedDay,
          now,
        });
      else if (data.mode === "safety") result = buildDepartureChecklist(plannerTrip);
      else
        result = await buildRuleBasedResearch(client, {
          query: data.query,
          trip: plannerTrip,
          compare: data.mode === "compare",
          now,
        });
    } catch {
      throw new Error("Le planificateur GlobeLink est momentanément indisponible.");
    }

    const answer = result.answer.slice(0, MAX_SAVED_CONTENT_LENGTH);
    const applicationPreview = buildAiPlusApplicationPreview(
      answer,
      summary?.startsOn,
      summary?.endsOn,
    );

    if (meteringAvailable) {
      await db.from("ai_usage").insert({
        user_id: userId,
        feature: "ai_pro",
        mode: data.mode,
        query_chars: data.query.length,
        source_count: result.sources.length,
      });
    }

    return {
      answer,
      sources: result.sources,
      liveSearch: false,
      subscribed: entitlement.entitled,
      access: entitlement.access,
      provider: "globelink-planner",
      remaining: Math.max(0, dailyLimit - usageToday - 1),
      dailyLimit,
      tripContext: summary,
      scopeDay: requestedDay,
      updatedAt: now.toISOString(),
      applicationPreview: applicationPreview,
    };
  });

export const saveAiPlusRecommendation = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((input: unknown) => {
    const data = input as { tripId?: unknown; title?: unknown; content?: unknown; scopeDay?: unknown };
    const tripId = cleanText(data.tripId, 80);
    const title = cleanText(data.title || "Recommandation GlobeLink+", 120);
    const content = String(data.content ?? "")
      .trim()
      .slice(0, MAX_SAVED_CONTENT_LENGTH);
    if (!tripId) throw new Error("Aucun voyage à mettre à jour.");
    if (content.length < 10)
      throw new Error("La recommandation est trop courte pour être enregistrée.");
    const scopeDay = typeof data.scopeDay === "string" && /^20\d{2}-\d{2}-\d{2}$/.test(data.scopeDay)
      ? data.scopeDay : null;
    return { tripId, title, content, scopeDay };
  })
  .handler(async ({ data, context }) => {
    const db = context.supabase as any;
    const entitlement = await readEntitlement(db, context.userId);
    if (!entitlement.entitled) throw new Error("AI_PRO_SUBSCRIPTION_REQUIRED");

    const { data: trip, error: tripError } = await db
      .from("trips")
      .select("id, title, city, country, budget, starts_on, ends_on, notes, travelers")
      .eq("id", data.tripId)
      .eq("user_id", context.userId)
      .maybeSingle();
    if (tripError || !trip) throw new Error("Voyage introuvable dans ton carnet.");

    const estimateContext = {
      query: data.content,
      city: trip.city,
      country: trip.country,
      startsOn: trip.starts_on,
      endsOn: trip.ends_on,
      travelers: trip.travelers,
    };
    const pricedContent = enrichAiPlusPricePlaceholders(data.content, estimateContext);
    const scopeDay = data.scopeDay &&
      (!trip.starts_on || data.scopeDay >= trip.starts_on) &&
      (!trip.ends_on || data.scopeDay <= trip.ends_on)
      ? data.scopeDay : null;
    const itineraryDays = splitAiPlusProgramByDay(
      pricedContent, trip.starts_on, trip.ends_on, estimateContext,
    ).filter((item) => !scopeDay || item.day === scopeDay);
    const budgetForecasts = parseAiPlusBudgetForecasts(
      pricedContent, trip.starts_on, trip.ends_on,
    ).filter((item) => !scopeDay || item.day === scopeDay);
    const { data: currentExpenses, error: currentExpensesError } = await db
      .from("trip_expenses")
      .select("amount, category, spent_on")
      .eq("trip_id", trip.id)
      .eq("user_id", context.userId);
    if (currentExpensesError)
      throw new Error("Impossible de vérifier le budget actuel du carnet.");

    const actualSpent = (currentExpenses ?? [])
      .filter((expense: any) => expense.category !== "Prévision IA+")
      .reduce((sum: number, expense: any) => sum + Number(expense.amount || 0), 0);
    const existingForecasts = (currentExpenses ?? [])
      .filter((expense: any) => expense.category === "Prévision IA+")
      .map((expense: any) => ({ day: expense.spent_on ?? null, amount: Number(expense.amount || 0) }));
    const saveBudgetGuard = evaluateAiPlusBudgetWithExisting(
      budgetForecasts, trip.budget, actualSpent, existingForecasts,
    );
    if (budgetForecasts.length && saveBudgetGuard.exceeded) {
      throw new Error(
        `Prévision GlobeLink+ bloquée : ${saveBudgetGuard.spent.toFixed(2)} € sont déjà dépensés et ${saveBudgetGuard.forecast.toFixed(2)} € de prévision dépasseraient le budget total de ${saveBudgetGuard.budget?.toFixed(2) ?? "0.00"} €.`,
      );
    }

    const actionable = itineraryDays.length > 0 || budgetForecasts.length > 0;

    if (!actionable) {
      const stamp = new Date().toISOString().slice(0, 10);
      const block = `\n\n---\n## ✨ IA+ · ${data.title}\n_${stamp}_\n\n${pricedContent}`;
      const existingNotes = String(trip.notes ?? "");
      const notes = `${existingNotes}${block}`.slice(-45_000);
      const { error: updateError } = await db
        .from("trips")
        .update({ notes })
        .eq("id", trip.id)
        .eq("user_id", context.userId);
      if (updateError)
        throw new Error("Impossible d'enregistrer la recommandation dans le carnet.");
      return {
        saved: true,
        tripId: String(trip.id),
        appliedDays: 0,
        appliedBudgetDays: 0,
        totalForecast: 0,
      };
    }

    const itineraryDateSet = new Set(itineraryDays.map((item) => item.day));
    const forecastDateSet = new Set(budgetForecasts.map((item) => item.day));
    const touchedDates = Array.from(new Set([...itineraryDateSet, ...forecastDateSet])).sort();

    const [programRowsResult, selectionRowsResult] = await Promise.all([
      touchedDates.length
        ? db
            .from("trip_entries")
            .select("id, title, notes, visited_on")
            .eq("trip_id", trip.id)
            .eq("user_id", context.userId)
            .eq("kind", "note")
            .in("visited_on", touchedDates)
            .like("title", "IA+ · %")
        : Promise.resolve({ data: [], error: null }),
      touchedDates.length
        ? db
            .from("trip_entries")
            .select("id, notes, visited_on")
            .eq("trip_id", trip.id)
            .eq("user_id", context.userId)
            .in("visited_on", touchedDates)
            .like("title", `${JOURNAL_SELECTION_TITLE_PREFIX}%`)
        : Promise.resolve({ data: [], error: null }),
    ]);

    if (programRowsResult.error)
      throw new Error("Impossible de lire le programme actuel du carnet.");
    if (selectionRowsResult.error)
      throw new Error("Impossible de lire les choix actuels du carnet.");

    const programByDay = new Map<string, ReturnType<typeof parseDayProgram>>();
    for (const row of programRowsResult.data ?? []) {
      if (!row.visited_on || !/^IA\+\s*·\s*Jour\s+\d+/i.test(String(row.title ?? ""))) continue;
      if (!programByDay.has(row.visited_on)) {
        programByDay.set(row.visited_on, parseDayProgram(String(row.notes ?? "")));
      }
    }
    for (const item of itineraryDays) {
      programByDay.set(item.day, parseDayProgram(item.notes));
    }

    const selectionsByDay = new Map<string, ReturnType<typeof buildProgramBudgetSelection>[]>();
    const staleSelectionIds: string[] = [];

    for (const row of selectionRowsResult.data ?? []) {
      const day = String(row.visited_on ?? "");
      if (!day) continue;
      let stored: any;
      try {
        stored = JSON.parse(String(row.notes ?? "{}"));
      } catch {
        if (itineraryDateSet.has(day) && row.id) staleSelectionIds.push(String(row.id));
        continue;
      }

      const dayProgram = programByDay.get(day);
      const section = dayProgram?.find((candidate) => candidate.key === stored?.sectionKey);
      const options = (section?.items ?? []).flatMap((value) => {
        const option = parseProgramOption(value);
        return option ? [option] : [];
      });
      const normalizedStored = parseProgramOption(
        `${String(stored?.optionLabel ?? "")} · ${String(stored?.text ?? "")}`,
      );
      const wantedLabel = normalizedStored?.label ?? String(stored?.optionLabel ?? "");
      const selected = options.find(
        (option) =>
          option.label.toLowerCase() === wantedLabel.toLowerCase() &&
          option.text.normalize("NFKC") === String(stored?.text ?? "").normalize("NFKC"),
      );

      if (!selected) {
        if (itineraryDateSet.has(day) && row.id) staleSelectionIds.push(String(row.id));
        continue;
      }

      const selections = selectionsByDay.get(day) ?? [];
      selections.push(
        buildProgramBudgetSelection({
          sectionKey: stored.sectionKey,
          optionLabel: selected.label,
          text: selected.text,
          baseOptionText: options[0]?.text ?? null,
        }),
      );
      selectionsByDay.set(day, selections);
    }

    if (staleSelectionIds.length) {
      const { error } = await db
        .from("trip_entries")
        .delete()
        .eq("user_id", context.userId)
        .in("id", staleSelectionIds);
      if (error) throw new Error("Impossible de nettoyer les anciens choix du carnet.");
    }

    if (itineraryDays.length) {
      const oldProgramIds = (programRowsResult.data ?? [])
        .filter(
          (row: any) =>
            itineraryDateSet.has(String(row.visited_on ?? "")) &&
            (/^IA\+\s*·\s*Jour\s+\d+/i.test(String(row.title ?? "")) ||
              /^IA\+\s*·\s*Archive programme/i.test(String(row.title ?? ""))),
        )
        .map((row: any) => String(row.id));
      if (oldProgramIds.length) {
        const { error } = await db
          .from("trip_entries")
          .delete()
          .eq("user_id", context.userId)
          .in("id", oldProgramIds);
        if (error) throw new Error("Impossible de remplacer l'ancien programme GlobeLink+.");
      }

      const dayRows = itineraryDays.map((item) => ({
        trip_id: trip.id,
        user_id: context.userId,
        day_date: item.day,
        ...(item.headline ? { headline: item.headline } : {}),
      }));
      const { error: dayError } = await db
        .from("trip_days")
        .upsert(dayRows, { onConflict: "trip_id,day_date" });
      if (dayError) throw new Error("Impossible de mettre à jour les journées du carnet.");

      const startMs = trip.starts_on ? Date.parse(`${trip.starts_on}T12:00:00Z`) : Number.NaN;
      const programRows = itineraryDays.map((item, index) => {
        const dayMs = Date.parse(`${item.day}T12:00:00Z`);
        const dayNumber =
          Number.isFinite(startMs) && Number.isFinite(dayMs)
            ? Math.max(1, Math.round((dayMs - startMs) / 86_400_000) + 1)
            : index + 1;
        return {
          trip_id: trip.id,
          user_id: context.userId,
          kind: "note",
          title: `IA+ · Jour ${dayNumber}`,
          notes: item.notes,
          visited_on: item.day,
          position: -100 + dayNumber - 1,
        };
      });
      const { error: insertProgramError } = await db.from("trip_entries").insert(programRows);
      if (insertProgramError) throw new Error("Impossible d'enregistrer le nouveau programme GlobeLink+.");
    }

    const forecastCleanupDates = Array.from(forecastDateSet);
    if (forecastCleanupDates.length) {
      const { error: deleteForecastError } = await db
        .from("trip_expenses")
        .delete()
        .eq("trip_id", trip.id)
        .eq("user_id", context.userId)
        .eq("category", "Prévision IA+")
        .in("spent_on", forecastCleanupDates);
      if (deleteForecastError)
        throw new Error("Impossible de remplacer les anciennes prévisions GlobeLink+.");
    }

    let appliedForecastTotal = 0;
    const forecastRows = budgetForecasts.map((forecast) => {
      const recalculated = recalculateForecastFromSelections(
        forecast.items,
        selectionsByDay.get(forecast.day) ?? [],
        trip.travelers,
      );
      appliedForecastTotal += recalculated.total;
      return {
        trip_id: trip.id,
        user_id: context.userId,
        label: `IA+ · Budget prévu · ${forecast.day}`,
        amount: recalculated.total,
        category: "Prévision IA+",
        spent_on: forecast.day,
        details: {
          source: "ia_plus",
          baseItems: forecast.items,
          items: recalculated.items,
          selections: recalculated.selections,
          updatedAt: new Date().toISOString(),
        },
      };
    });
    if (forecastRows.length) {
      const { error: insertForecastError } = await db.from("trip_expenses").insert(forecastRows);
      if (insertForecastError) throw new Error("Impossible d'appliquer le budget GlobeLink+ au carnet.");
    }

    return {
      saved: true,
      tripId: String(trip.id),
      appliedDays: itineraryDays.length,
      appliedBudgetDays: budgetForecasts.length,
      totalForecast: Math.round(appliedForecastTotal * 100) / 100,
    };
  });

// Ancien checkout conservé pour compatibilité avec d'anciens liens internes.
export const createAiProCheckout = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator(() => ({}))
  .handler(async ({ context }) => {
    const secret = process.env.STRIPE_SECRET_KEY;
    const priceId =
      process.env.STRIPE_AI_PRO_PRICE_ID || process.env.STRIPE_AI_PLUS_MONTHLY_PRICE_ID;
    if (!secret || !priceId) throw new Error("Le paiement GlobeLink+ n'est pas encore configuré.");

    const claims = context.claims as Record<string, unknown>;
    const email = typeof claims.email === "string" ? claims.email : undefined;
    const origin = publicAppOrigin();
    const params = new URLSearchParams();
    params.set("mode", "subscription");
    params.set("line_items[0][price]", priceId);
    params.set("line_items[0][quantity]", "1");
    params.set("client_reference_id", context.userId);
    params.set("metadata[user_id]", context.userId);
    params.set("subscription_data[metadata][user_id]", context.userId);
    params.set("success_url", `${origin}/ai-pro?checkout=success`);
    params.set("cancel_url", `${origin}/ai-pro?checkout=cancelled`);
    params.set("allow_promotion_codes", "true");
    if (email) params.set("customer_email", email);

    const response = await fetch("https://api.stripe.com/v1/checkout/sessions", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${secret}`,
        "Content-Type": "application/x-www-form-urlencoded",
      },
      body: params,
    });
    const payload = (await response.json()) as { url?: string; error?: { message?: string } };
    if (!response.ok || !payload.url)
      throw new Error(payload.error?.message || "Impossible d'ouvrir le paiement sécurisé.");
    return { url: payload.url };
  });
