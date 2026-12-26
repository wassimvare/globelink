import { createFileRoute, Link, ClientOnly } from "@tanstack/react-router";
import { useEffect, useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import {
  ArrowLeft,
  CalendarDays,
  Camera,
  Loader2,
  MapPin,
  Pencil,
  Plus,
  RefreshCw,
  Sparkles,
  Trash2,
  Wallet,
  Users,
} from "lucide-react";
import ReactMarkdown from "react-markdown";
import { toast } from "sonner";
import { AppHeader } from "@/components/AppHeader";
import { CitySheetLink } from "@/components/city-sheets/CitySheetLink";
import { AIContextActions } from "@/components/AIContextActions";
import { TripDeparturePreparation } from "@/components/trips/TripDeparturePreparation";
import { TripJourneyRail } from "@/components/TripJourneyRail";
// AI_CONTEXT_LAYER_V1_TRIP
// JOURNEY_CONTINUITY_V1_TRIP
import { TripDaySectionPremium } from "@/components/TripDaySectionPremium";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { TripBudgetTravelersFields } from "@/components/trips/TripBudgetTravelersFields";
import { Textarea } from "@/components/ui/textarea";
import { supabase } from "@/integrations/supabase/client";
import { geocodeDestinationLocation } from "@/lib/place-geocoding.functions";
import { useAuth } from "@/lib/auth-context";
import {
  MAP_TILE_ATTRIBUTION,
  MAP_TILE_MAX_ZOOM,
  MAP_TILE_POLICY_OPTIONS,
  MAP_TILE_URL,
} from "@/lib/map-tiles";
import { finalizeTrip } from "@/lib/trip-finalize.functions";
import { resolvedDestinationCover } from "@/lib/destination-cover";
import { getSignedMediaUrl } from "@/lib/storage";
import { geocodePlaceLocation } from "@/lib/place-geocoding.functions";
import {
  buildTripUpdate,
  formatTripDate,
  tripStatusLabel,
  type TripFormState,
} from "@/features/travel/trip-domain";
import { isInternalJournalEntry } from "@/features/travel/day-program";
import { buildTripDateRange, tripBudgetSnapshot } from "@/features/travel/trip-journey";

export const Route = createFileRoute("/_authenticated/trips/$id")({
  component: TripDetail,
});

function TripDetail() {
  const { id } = Route.useParams();
  const { user } = useAuth();
  const qc = useQueryClient();
  const finalize = useServerFn(finalizeTrip);
  const [showRecap, setShowRecap] = useState(false);

  const {
    data: trip,
    isLoading: tripLoading,
    error: tripError,
  } = useQuery({
    queryKey: ["trip", id, user?.id],
    enabled: !!user,
    queryFn: async () => {
      const { data, error } = await supabase
        .from("trips")
        .select("*")
        .eq("id", id)
        .eq("user_id", user!.id)
        .maybeSingle();
      if (error) throw error;
      return data;
    },
  });

  const { data: entries, error: entriesError } = useQuery({
    queryKey: ["trip-entries", id],
    enabled: !!user,
    queryFn: async () => {
      const { data, error } = await supabase
        .from("trip_entries")
        .select("*")
        .eq("trip_id", id)
        .eq("user_id", user!.id)
        .order("visited_on")
        .order("position");
      if (error) throw error;
      return data ?? [];
    },
  });

  const { data: expenses, error: expensesError, isFetching: expensesRefreshing } = useQuery({
    queryKey: ["trip-expenses", id],
    enabled: !!user,
    queryFn: async () => {
      const { data, error } = await supabase
        .from("trip_expenses")
        .select("*")
        .eq("trip_id", id)
        .eq("user_id", user!.id)
        .order("spent_on");
      if (error) throw error;
      return data ?? [];
    },
  });

  const { data: days, error: daysError } = useQuery({
    queryKey: ["trip-days", id],
    enabled: !!user,
    queryFn: async () => {
      const { data, error } = await supabase
        .from("trip_days")
        .select("*")
        .eq("trip_id", id)
        .eq("user_id", user!.id)
        .order("day_date");
      if (error) throw error;
      return data ?? [];
    },
  });

  const dayList = useMemo(() => {
    const set = new Set<string>();
    (days ?? []).forEach((day) => set.add(day.day_date));
    (entries ?? []).forEach((entry) => entry.visited_on && set.add(entry.visited_on));
    (expenses ?? []).forEach((expense) => expense.spent_on && set.add(expense.spent_on));

    buildTripDateRange(trip?.starts_on, trip?.ends_on, 366).forEach((day) => set.add(day));

    return Array.from(set).sort();
  }, [days, entries, expenses, trip?.starts_on, trip?.ends_on]);

  const userEntries = useMemo(
    () => (entries ?? []).filter((entry) => !isInternalJournalEntry(entry)),
    [entries],
  );
  const planningEntries = useMemo(
    () => userEntries.filter((entry) => !entry.visited_on),
    [userEntries],
  );
  const actualExpenses = useMemo(
    () => (expenses ?? []).filter((expense) => expense.category !== "Prévision IA+"),
    [expenses],
  );
  const forecastTotal = useMemo(
    () =>
      (expenses ?? [])
        .filter((expense) => expense.category === "Prévision IA+")
        .reduce((sum, expense) => sum + Number(expense.amount || 0), 0),
    [expenses],
  );
  const totalSpent = actualExpenses.reduce((sum, expense) => sum + Number(expense.amount || 0), 0);
  const budgetState = useMemo(
    () => tripBudgetSnapshot({ budget: trip?.budget, spent: totalSpent, forecast: forecastTotal }),
    [trip?.budget, totalSpent, forecastTotal],
  );
  const budget = budgetState.budget;

  const doFinalize = useMutation({
    mutationFn: async () => finalize({ data: { tripId: id } }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["trip", id] });
      toast.success("Voyage finalisé ✨");
      setShowRecap(true);
    },
    onError: (error: any) => toast.error(error?.message ?? "Erreur"),
  });

  if (tripLoading) {
    return (
      <div className="app-page">
        <AppHeader />
        <div className="mx-auto max-w-5xl px-4 py-8">
          <div className="skeleton h-64 rounded-3xl" />
          <div className="mt-5 skeleton h-40 rounded-3xl" />
        </div>
      </div>
    );
  }

  const loadError = tripError || entriesError || expensesError || daysError;
  if (loadError || !trip) {
    return (
      <div className="app-page">
        <AppHeader />
        <div className="mx-auto max-w-4xl px-4 py-16 text-center">
          <h1 className="font-display text-2xl">Voyage introuvable</h1>
          <p className="mt-2 text-sm text-muted-foreground">
            Ce voyage n’existe plus ou n’est pas accessible avec ce compte.
          </p>
          <Button asChild variant="outline" className="mt-5 rounded-full">
            <Link to="/trips">Retour à mes voyages</Link>
          </Button>
        </div>
      </div>
    );
  }

  const finalized = !!trip.finalized_at;

  return (
    <div className="app-page">
      <AppHeader />
      <div className="mx-auto max-w-5xl px-4 py-6 sm:py-8">
        <Link
          to="/trips"
          className="inline-flex items-center gap-1 text-sm text-muted-foreground transition hover:text-foreground"
        >
          <ArrowLeft className="h-4 w-4" /> Mon carnet
        </Link>

        <header className="mt-4 overflow-hidden rounded-3xl border border-border bg-card shadow-elevated">
          <div className="relative aspect-[16/6] bg-muted">
            {trip.cover_url ? (
              <img
                src={resolvedDestinationCover(trip.cover_url, trip.country, trip.city)}
                alt=""
                className="h-full w-full object-cover"
              />
            ) : (
              <div className="grid h-full place-items-center gradient-hero text-6xl text-white">🌍</div>
            )}
            <div className="absolute inset-0 bg-gradient-to-t from-black/70 via-black/10 to-transparent" />
            <div className="absolute inset-x-0 bottom-0 p-5 text-white sm:p-6">
              <div className="flex flex-wrap items-center gap-2 text-xs uppercase tracking-wider opacity-90">
                <Badge className="border-0 bg-white/20 text-white backdrop-blur">
                  {finalized ? "🏁 Voyage terminé" : tripStatusLabel(trip.status)}
                </Badge>
                {trip.starts_on && (
                  <span>
                    {formatTripDate(trip.starts_on)} → {trip.ends_on ? formatTripDate(trip.ends_on) : "date libre"}
                  </span>
                )}
              </div>
              <h1 className="mt-2 font-display text-3xl leading-tight sm:text-4xl md:text-5xl">
                {trip.title}
              </h1>
              <p className="mt-1 flex items-center gap-1 text-sm opacity-90">
                <MapPin className="h-4 w-4" /> {[trip.city, trip.country].filter(Boolean).join(", ")}
              </p>
              {trip.city && (
                <div className="mt-2">
                  <CitySheetLink
                    city={trip.city}
                    className="inline-flex min-h-8 items-center gap-1.5 rounded-full border border-white/40 bg-black/25 px-3 text-xs font-semibold text-white backdrop-blur transition hover:bg-white/15"
                  />
                </div>
              )}
              <p className="mt-1 flex items-center gap-1 text-sm opacity-90">
                <Users className="h-4 w-4" /> {trip.travelers ?? 1} voyageur{(trip.travelers ?? 1) > 1 ? "s" : ""}
              </p>
            </div>
          </div>

          <div className="grid grid-cols-2 gap-px bg-border md:grid-cols-4">
            <QuickStat label="Étapes" value={String(userEntries.length)} />
            <QuickStat label="Jours" value={String(dayList.length || 0)} />
            <QuickStat
              label="Photos"
              value={String(
                userEntries.reduce(
                  (count, entry) =>
                    count + (entry.media_urls?.length ?? 0) + (entry.image_url ? 1 : 0),
                  0,
                ),
              )}
            />
            <QuickStat label="Dépensé" value={`${totalSpent.toFixed(0)} €`} />
          </div>

          {(budget > 0 || forecastTotal > 0) && (
            <div className="p-4">
              {budget > 0 ? (
                <>
                  <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
                    <span className="flex items-center gap-1">
                      <Wallet className="h-3.5 w-3.5" /> Dépenses réelles
                    </span>
                    <span className="tabular-nums">
                      {totalSpent.toFixed(2)} € / {budget.toFixed(0)} €
                    </span>
                  </div>
                  <div className="mt-2 h-2 overflow-hidden rounded-full bg-secondary">
                    <div
                      className={`h-full transition-all ${
                        budgetState.isOverBudget ? "bg-destructive" : "gradient-hero"
                      }`}
                      style={{ width: `${Math.min(100, budgetState.spentPct)}%` }}
                    />
                  </div>
                  <div className="mt-2 flex flex-wrap items-center justify-between gap-2 text-xs">
                    <span
                      className={
                        budgetState.isOverBudget ? "font-semibold text-destructive" : "text-muted-foreground"
                      }
                    >
                      {budgetState.remaining != null && budgetState.remaining >= 0
                        ? `${budgetState.remaining.toFixed(2)} € restants`
                        : `${Math.abs(budgetState.remaining ?? 0).toFixed(2)} € au-dessus du budget`}
                    </span>
                    <button
                      type="button"
                      aria-label="Actualiser le budget du carnet"
                      disabled={expensesRefreshing}
                      onClick={() => {
                        void Promise.all([
                          qc.invalidateQueries({ queryKey: ["trip-expenses", id] }),
                          qc.invalidateQueries({ queryKey: ["trip", id] }),
                        ]);
                      }}
                      className="inline-flex items-center gap-1 rounded-full border border-border/70 px-2.5 py-1 text-muted-foreground transition hover:bg-secondary disabled:opacity-60"
                    >
                      <RefreshCw className={`h-3.5 w-3.5 ${expensesRefreshing ? "animate-spin" : ""}`} />
                      Actualiser
                    </button>
                  </div>
                  <div className="mt-3 rounded-xl border border-border/70 bg-background/45 p-3 text-xs">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="text-muted-foreground">Prévisions GlobeLink+ enregistrées (non dépensées)</span>
                      <span className="font-semibold tabular-nums">{forecastTotal.toFixed(2)} €</span>
                    </div>
                    <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
                      <span className="text-muted-foreground">Reste après dépenses et prévisions</span>
                      <span className={`font-semibold tabular-nums ${budgetState.isProjectedOverBudget ? "text-destructive" : "text-primary"}`}>
                        {budgetState.projectedRemaining != null
                          ? budgetState.projectedRemaining >= 0
                            ? `${budgetState.projectedRemaining.toFixed(2)} €`
                            : `Dépassement de ${Math.abs(budgetState.projectedRemaining).toFixed(2)} €`
                          : "Non calculable"}
                      </span>
                    </div>
                    <p className="mt-2 leading-relaxed text-muted-foreground">
                      Une réorganisation GlobeLink+ sans nouvelle prévision validée modifie le programme,
                      mais ne change pas les montants du budget.
                    </p>
                  </div>
                </>
              ) : (
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                  <span className="text-muted-foreground">Prévision GlobeLink+ du voyage</span>
                  <span className="rounded-full bg-primary/10 px-2.5 py-1 font-semibold tabular-nums text-primary">
                    {forecastTotal.toFixed(2)} € prévu · ajoute un budget pour suivre l’écart
                  </span>
                </div>
              )}
            </div>
          )}
        </header>

        {!finalized && <EditTripButton trip={trip} userId={user!.id} />}

        <TripJourneyRail
          tripId={id}
          tripTitle={trip.title}
          city={trip.city}
          country={trip.country}
          startsOn={trip.starts_on}
          endsOn={trip.ends_on}
          entryCount={userEntries.length}
        />

        {!finalized && (
          <section className="mt-4 overflow-hidden rounded-3xl border border-violet-400/20 bg-gradient-to-r from-violet-500/[0.08] via-card to-cyan-500/[0.06] p-4 shadow-soft sm:p-5">
            <div className="flex flex-col gap-4 lg:flex-row lg:items-center lg:justify-between">
              <div>
                <div className="flex items-center gap-2 text-sm font-bold text-violet-500">
                  <Sparkles className="h-4 w-4" /> Recherche GlobeLink et GlobeLink+ dans ce voyage
                </div>
                <p className="mt-1 max-w-2xl text-sm text-muted-foreground">
                  Demande un conseil rapide gratuitement, ou laisse GlobeLink+ lire ce carnet précis pour réorganiser tes journées, ton budget et tes étapes.
                </p>
              </div>
              <AIContextActions
                destination={[trip.city, trip.country].filter(Boolean).join(", ")}
                freePrompt={`que faire à ${trip.city || trip.title}`}
                proPrompt={`Analyse le voyage "${trip.title}" dans mon carnet GlobeLink et organise ou réorganise mes journées de façon réaliste, en réduisant les trajets et en respectant mon budget.`}
                proMode="plan"
                tripId={id}
                freeLabel="Lieux à découvrir"
                proLabel="Organiser ce voyage avec GlobeLink+"
                compact
              />
            </div>
          </section>
        )}

        {!finalized && (
          <TripDeparturePreparation
            tripId={id}
            destination={[trip.city, trip.country].filter(Boolean).join(", ")}
            notes={trip.notes}
          />
        )}

        {planningEntries.length > 0 && (
          <PlanningInbox
            entries={planningEntries}
            tripId={id}
            userId={user!.id}
            dayOptions={dayList}
          />
        )}

        {userEntries.some((entry) => entry.lat != null && entry.lng != null) && (
          <section className="mt-6 overflow-hidden rounded-3xl border border-border bg-card shadow-soft">
            <div className="flex items-center justify-between px-4 py-3">
              <h2 className="font-display text-lg">🗺️ Parcours</h2>
              {finalized && (
                <Button
                  size="sm"
                  variant="ghost"
                  className="rounded-full"
                  onClick={() => setShowRecap(true)}
                >
                  Voir le recap →
                </Button>
              )}
            </div>
            <div className="h-72 border-t border-border">
              <ClientOnly
                fallback={
                  <div className="grid h-full place-items-center text-muted-foreground">
                    Chargement…
                  </div>
                }
              >
                <TripRouteMap entries={userEntries} />
              </ClientOnly>
            </div>
          </section>
        )}

        <section className="mt-8">
          <div className="mb-5 flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
            <div>
              <h2 className="font-display text-2xl">Ton journal de voyage</h2>
              <p className="mt-1 max-w-2xl text-sm text-muted-foreground">
                Chaque journée est organisée clairement : programme, météo, humeur et budget au même endroit.
              </p>
            </div>
            {dayList.length > 0 && !(trip.starts_on && trip.ends_on) && (
              <AddDayButton
                tripId={id}
                userId={user!.id}
                existing={dayList}
                startsOn={trip.starts_on}
                endsOn={trip.ends_on}
              />
            )}
          </div>

          <div className="mb-6 grid gap-2 sm:grid-cols-3">
            <div className="flex items-center gap-3 rounded-2xl border border-border bg-card p-3 shadow-soft">
              <span className="grid h-8 w-8 shrink-0 place-items-center rounded-full bg-primary/10 text-sm font-bold text-primary">
                1
              </span>
              <div>
                <p className="text-sm font-medium">Ajoute une journée</p>
                <p className="text-xs text-muted-foreground">Choisis simplement la date.</p>
              </div>
            </div>
            <div className="flex items-center gap-3 rounded-2xl border border-border bg-card p-3 shadow-soft">
              <span className="grid h-8 w-8 shrink-0 place-items-center rounded-full bg-primary/10 text-sm font-bold text-primary">
                2
              </span>
              <div>
                <p className="text-sm font-medium">Raconte ta journée</p>
                <p className="text-xs text-muted-foreground">Programme, photos, lieux et dépenses.</p>
              </div>
            </div>
            <div className="flex items-center gap-3 rounded-2xl border border-border bg-card p-3 shadow-soft">
              <span className="grid h-8 w-8 shrink-0 place-items-center rounded-full bg-primary/10 text-sm font-bold text-primary">
                3
              </span>
              <div>
                <p className="text-sm font-medium">Génère ton souvenir</p>
                <p className="text-xs text-muted-foreground">Finalise quand tout est prêt.</p>
              </div>
            </div>
          </div>

          {dayList.length === 0 ? (
            <div className="rounded-3xl border border-dashed border-border bg-card/40 p-6 text-center sm:p-10">
              <div className="mx-auto grid h-12 w-12 place-items-center rounded-2xl bg-primary/10 text-primary">
                <Camera className="h-6 w-6" />
              </div>
              <h3 className="mt-4 font-display text-xl">Commence par ta première journée</h3>
              <p className="mx-auto mt-2 max-w-md text-sm text-muted-foreground">
                Choisis la date. Tu pourras ensuite ajouter ton programme, tes dépenses, la météo et tes souvenirs.
              </p>
              <div className="mt-5 flex justify-center">
                <AddDayButton
                  tripId={id}
                  userId={user!.id}
                  existing={dayList}
                  startsOn={trip.starts_on}
                  endsOn={trip.ends_on}
                  prominent
                />
              </div>
            </div>
          ) : (
            <div className="space-y-7">
              {dayList.map((date, index) => (
                <TripDaySectionPremium
                  key={date}
                  index={index + 1}
                  day={date}
                  tripId={id}
                  userId={user!.id}
                  meta={days?.find((item) => item.day_date === date)}
                  entries={(entries ?? []).filter((entry) => entry.visited_on === date)}
                  allEntries={entries ?? []}
                  expenses={(expenses ?? []).filter((expense) => expense.spent_on === date)}
                />
              ))}
            </div>
          )}
        </section>

        <div className="mt-10 rounded-3xl border border-border bg-card p-6 shadow-soft">
          {finalized ? (
            <div className="flex flex-col items-center gap-3 text-center">
              <div className="text-4xl">🏁</div>
              <h3 className="font-display text-2xl">Ce voyage est bouclé</h3>
              <p className="text-sm text-muted-foreground">
                Revis-le en un clic : parcours animé, résumé, statistiques et souvenirs.
              </p>
              <Button
                className="rounded-full gradient-hero text-primary-foreground shadow-soft"
                onClick={() => setShowRecap(true)}
              >
                <Sparkles className="mr-2 h-4 w-4" /> Voir mon recap
              </Button>
            </div>
          ) : (
            <div className="flex flex-col items-center gap-3 text-center">
              <div className="text-4xl">✨</div>
              <h3 className="font-display text-2xl">Finaliser le voyage</h3>
              <p className="max-w-md text-sm text-muted-foreground">
                {dayList.length === 0
                  ? "Ajoute au moins une journée avant de finaliser ton voyage."
                  : "Quand ton journal est prêt, on génère automatiquement le résumé, les statistiques, la carte animée et la vidéo souvenir."}
              </p>
              <Button
                className="rounded-full gradient-hero text-primary-foreground shadow-elevated"
                disabled={doFinalize.isPending || dayList.length === 0}
                onClick={() => doFinalize.mutate()}
              >
                {doFinalize.isPending ? (
                  <>
                    <Loader2 className="mr-2 h-4 w-4 animate-spin" /> Génération…
                  </>
                ) : (
                  <>
                    <Sparkles className="mr-2 h-4 w-4" /> Finaliser & générer le recap
                  </>
                )}
              </Button>
            </div>
          )}
        </div>
      </div>

      <RecapDialog
        open={showRecap}
        onOpenChange={setShowRecap}
        trip={trip}
        entries={userEntries}
        expenses={expenses ?? []}
        days={days ?? []}
      />
    </div>
  );
}

function EditTripButton({ trip, userId }: { trip: any; userId: string }) {
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const initialForm = (): TripFormState => ({
    title: String(trip.title ?? ""),
    country: String(trip.country ?? ""),
    city: String(trip.city ?? ""),
    budget: trip.budget == null ? "" : String(trip.budget),
    travelers: String(trip.travelers ?? 1),
    startsOn: String(trip.starts_on ?? ""),
    endsOn: String(trip.ends_on ?? ""),
    notes: String(trip.notes ?? ""),
  });
  const [form, setForm] = useState<TripFormState>(initialForm);

  const save = useMutation({
    mutationFn: async () => {
      const patch = buildTripUpdate(form);
      const { error } = await supabase
        .from("trips")
        .update(patch)
        .eq("id", trip.id)
        .eq("user_id", userId);
      if (error) throw error;
    },
    onSuccess: async () => {
      await Promise.all([
        qc.invalidateQueries({ queryKey: ["trip", trip.id] }),
        qc.invalidateQueries({ queryKey: ["trips"] }),
        qc.invalidateQueries({ queryKey: ["add-to-trip-picker"] }),
      ]);
      setOpen(false);
      toast.success("Voyage mis à jour");
    },
    onError: (error: any) => toast.error(error?.message ?? "Impossible de modifier ce voyage."),
  });

  return (
    <div className="mt-3 flex justify-end">
      <Dialog
        open={open}
        onOpenChange={(nextOpen) => {
          setOpen(nextOpen);
          if (nextOpen) setForm(initialForm());
        }}
      >
        <DialogTrigger asChild>
          <Button variant="outline" size="sm" className="rounded-full">
            <Pencil className="mr-2 h-4 w-4" /> Modifier le voyage
          </Button>
        </DialogTrigger>
        <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>Modifier le voyage</DialogTitle>
          </DialogHeader>
          <div className="grid gap-3">
            <Input
              aria-label="Titre du voyage"
              placeholder="Titre"
              value={form.title}
              onChange={(event) => setForm({ ...form, title: event.target.value })}
            />
            <div className="grid gap-3 sm:grid-cols-2">
              <Input
                aria-label="Pays du voyage"
                placeholder="Pays *"
                value={form.country}
                onChange={(event) => setForm({ ...form, country: event.target.value })}
              />
              <Input
                aria-label="Ville du voyage"
                placeholder="Ville / région"
                value={form.city}
                onChange={(event) => setForm({ ...form, city: event.target.value })}
              />
            </div>
            <div className="grid gap-3 sm:grid-cols-2">
              <label className="space-y-1.5 text-xs font-medium text-muted-foreground">
                Départ
                <Input
                  type="date"
                  value={form.startsOn}
                  onChange={(event) => setForm({ ...form, startsOn: event.target.value })}
                />
              </label>
              <label className="space-y-1.5 text-xs font-medium text-muted-foreground">
                Retour
                <Input
                  type="date"
                  min={form.startsOn || undefined}
                  value={form.endsOn}
                  onChange={(event) => setForm({ ...form, endsOn: event.target.value })}
                />
              </label>
            </div>
            <TripBudgetTravelersFields
              budget={form.budget}
              travelers={form.travelers}
              onBudgetChange={(budget) => setForm({ ...form, budget })}
              onTravelersChange={(travelers) => setForm({ ...form, travelers })}
            />
            <Textarea
              aria-label="Notes du voyage"
              rows={4}
              placeholder="Notes, plans, envies…"
              value={form.notes}
              onChange={(event) => setForm({ ...form, notes: event.target.value })}
            />
          </div>
          <DialogFooter>
            <Button
              type="button"
              disabled={save.isPending || !form.country.trim()}
              onClick={() => save.mutate()}
            >
              {save.isPending ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : null}
              Enregistrer
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

function PlanningInbox({
  entries,
  tripId,
  userId,
  dayOptions,
}: {
  entries: any[];
  tripId: string;
  userId: string;
  dayOptions: string[];
}) {
  const qc = useQueryClient();
  const [pendingId, setPendingId] = useState<string | null>(null);

  const assignDay = async (entryId: string, day: string) => {
    if (!day || pendingId) return;
    setPendingId(entryId);
    try {
      const { error } = await supabase
        .from("trip_entries")
        .update({ visited_on: day })
        .eq("id", entryId)
        .eq("trip_id", tripId)
        .eq("user_id", userId);
      if (error) throw error;
      await qc.invalidateQueries({ queryKey: ["trip-entries", tripId] });
      toast.success("Lieu ajouté à la journée");
    } catch (error: any) {
      toast.error(error?.message ?? "Impossible de planifier ce lieu.");
    } finally {
      setPendingId(null);
    }
  };

  const removeEntry = async (entryId: string) => {
    if (pendingId) return;
    setPendingId(entryId);
    try {
      const { error } = await supabase
        .from("trip_entries")
        .delete()
        .eq("id", entryId)
        .eq("trip_id", tripId)
        .eq("user_id", userId);
      if (error) throw error;
      await qc.invalidateQueries({ queryKey: ["trip-entries", tripId] });
      toast.success("Élément retiré du voyage");
    } catch (error: any) {
      toast.error(error?.message ?? "Impossible de retirer cet élément.");
    } finally {
      setPendingId(null);
    }
  };

  return (
    <section
      data-testid="trip-planning-inbox"
      className="mt-6 overflow-hidden rounded-3xl border border-amber-400/20 bg-amber-500/[0.05] shadow-soft"
    >
      <div className="flex items-start gap-3 border-b border-border/60 p-4 sm:p-5">
        <span className="grid h-10 w-10 shrink-0 place-items-center rounded-2xl bg-amber-500/15 text-amber-500">
          <CalendarDays className="h-5 w-5" />
        </span>
        <div>
          <h2 className="font-display text-lg font-bold">À organiser</h2>
          <p className="mt-0.5 text-xs leading-relaxed text-muted-foreground">
            Les lieux ajoutés depuis Explorer restent ici tant que tu ne leur as pas choisi une journée.
          </p>
        </div>
      </div>

      <div className="grid gap-2 p-3 sm:p-4">
        {entries.map((entry) => (
          <div
            key={entry.id}
            className="grid gap-3 rounded-2xl border border-border/70 bg-card p-3 sm:grid-cols-[1fr_auto] sm:items-center"
          >
            <div className="min-w-0">
              <p className="truncate text-sm font-semibold">{entry.title}</p>
              {(entry.city || entry.country) && (
                <p className="mt-1 flex items-center gap-1 truncate text-xs text-muted-foreground">
                  <MapPin className="h-3.5 w-3.5 shrink-0" />
                  {[entry.city, entry.country].filter(Boolean).join(", ")}
                </p>
              )}
            </div>
            <div className="flex min-w-0 items-center gap-2">
              {dayOptions.length > 0 ? (
                <select
                  aria-label={`Planifier ${entry.title}`}
                  defaultValue=""
                  disabled={pendingId === entry.id}
                  onChange={(event) => {
                    const value = event.target.value;
                    if (value) void assignDay(entry.id, value);
                  }}
                  className="h-10 min-w-0 flex-1 rounded-xl border border-border bg-background px-3 text-sm outline-none focus:border-primary/50 sm:w-44"
                >
                  <option value="">Choisir un jour</option>
                  {dayOptions.map((day) => (
                    <option key={day} value={day}>
                      {formatTripDate(day)}
                    </option>
                  ))}
                </select>
              ) : (
                <span className="text-xs text-muted-foreground">Ajoute d’abord une journée.</span>
              )}
              <button
                type="button"
                aria-label={`Retirer ${entry.title} du voyage`}
                disabled={pendingId === entry.id}
                onClick={() => void removeEntry(entry.id)}
                className="grid h-10 w-10 shrink-0 place-items-center rounded-xl text-muted-foreground transition hover:bg-destructive/10 hover:text-destructive disabled:opacity-50"
              >
                {pendingId === entry.id ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : (
                  <Trash2 className="h-4 w-4" />
                )}
              </button>
            </div>
          </div>
        ))}
      </div>
    </section>
  );
}

function QuickStat({ label, value }: { label: string; value: string }) {
  return (
    <div className="bg-card p-4 text-center">
      <div className="font-display text-2xl">{value}</div>
      <div className="text-[11px] uppercase tracking-wider text-muted-foreground">{label}</div>
    </div>
  );
}

function AddDayButton({
  tripId,
  userId,
  existing,
  startsOn,
  endsOn,
  prominent = false,
}: {
  tripId: string;
  userId: string;
  existing: string[];
  startsOn?: string | null;
  endsOn?: string | null;
  prominent?: boolean;
}) {
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);

  const suggestedDate = useMemo(() => {
    const used = new Set(existing);
    const addDay = (value: string) => {
      const [year, month, date] = value.split("-").map(Number);
      return new Date(Date.UTC(year, month - 1, date + 1)).toISOString().slice(0, 10);
    };

    if (startsOn) {
      let candidate = startsOn;
      while (used.has(candidate) && (!endsOn || candidate < endsOn)) candidate = addDay(candidate);
      if (!used.has(candidate) && (!endsOn || candidate <= endsOn)) return candidate;
    }

    if (startsOn && endsOn) return "";
    if (existing.length > 0) return addDay([...existing].sort().at(-1)!);
    return startsOn || new Date().toISOString().slice(0, 10);
  }, [existing, startsOn, endsOn]);

  const [date, setDate] = useState(suggestedDate);

  const create = useMutation({
    mutationFn: async () => {
      if (!date) throw new Error("Choisis une date pour cette journée.");
      if (existing.includes(date)) {
        const duplicate = new Error("Cette journée est déjà dans ton carnet.") as Error & { code?: string };
        duplicate.code = "DUPLICATE_DAY";
        throw duplicate;
      }

      const { error } = await supabase.from("trip_days").insert({
        trip_id: tripId,
        user_id: userId,
        day_date: date,
      });
      if (error) throw error;
    },
    onSuccess: async () => {
      await qc.invalidateQueries({ queryKey: ["trip-days", tripId] });
      toast.success("Journée ajoutée au carnet");
      setOpen(false);
    },
    onError: (error: any) => {
      if (error?.code === "23505" || error?.code === "DUPLICATE_DAY") {
        toast.error("Cette journée est déjà dans ton carnet.");
        return;
      }
      toast.error(error?.message ?? "Impossible d’ajouter cette journée. Réessaie.");
    },
  });

  const formatDate = (value: string) =>
    new Date(`${value}T12:00:00`).toLocaleDateString("fr-FR", {
      day: "numeric",
      month: "long",
      year: "numeric",
    });

  return (
    <Dialog
      open={open}
      onOpenChange={(nextOpen) => {
        setOpen(nextOpen);
        if (nextOpen) setDate(suggestedDate);
      }}
    >
      <DialogTrigger asChild>
        <Button
          size={prominent ? "default" : "sm"}
          variant={prominent ? "default" : "outline"}
          className={
            prominent
              ? "rounded-full gradient-hero px-6 text-primary-foreground shadow-soft"
              : "rounded-full"
          }
        >
          <Plus className="mr-1.5 h-4 w-4" />
          {prominent ? "Ajouter ma première journée" : "Ajouter une journée"}
        </Button>
      </DialogTrigger>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Ajouter une journée au carnet</DialogTitle>
        </DialogHeader>
        <div className="space-y-3">
          <p className="text-sm text-muted-foreground">
            Choisis la date de ta journée. Tu pourras ensuite y ajouter tes activités, notes et dépenses.
          </p>
          <label className="block text-sm font-medium" htmlFor={`trip-day-${tripId}`}>
            Date de la journée
          </label>
          <Input
            id={`trip-day-${tripId}`}
            type="date"
            value={date}
            min={startsOn ?? undefined}
            max={endsOn ?? undefined}
            onChange={(event) => setDate(event.target.value)}
          />
          {startsOn && endsOn && (
            <p className="text-xs text-muted-foreground">
              Dates du voyage : {formatDate(startsOn)} → {formatDate(endsOn)}
            </p>
          )}
        </div>
        <DialogFooter className="gap-2 sm:gap-0">
          <Button variant="outline" onClick={() => setOpen(false)} disabled={create.isPending}>
            Annuler
          </Button>
          <Button
            className="rounded-full gradient-hero text-primary-foreground"
            disabled={!date || create.isPending || existing.includes(date)}
            onClick={() => create.mutate()}
          >
            {create.isPending ? (
              <>
                <Loader2 className="mr-2 h-4 w-4 animate-spin" /> Ajout…
              </>
            ) : (
              <>
                <Plus className="mr-2 h-4 w-4" /> Ajouter la journée
              </>
            )}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function TripRouteMap({ entries, zoomLevel = 4 }: { entries: any[]; zoomLevel?: number }) {
  const [Mod, setMod] = useState<typeof import("react-leaflet") | null>(null);
  const [L, setL] = useState<typeof import("leaflet") | null>(null);

  useEffect(() => {
    Promise.all([import("react-leaflet"), import("leaflet")]).then(([reactLeaflet, leaflet]) => {
      setL(leaflet);
      setMod(reactLeaflet);
    });
  }, []);

  const geo = entries.filter((entry) => entry.lat != null && entry.lng != null);
  if (!Mod || !L || geo.length === 0) {
    return (
      <div className="grid h-full place-items-center bg-secondary text-sm text-muted-foreground">
        Ajoute un lieu à un souvenir pour afficher ton parcours
      </div>
    );
  }

  const { MapContainer, Marker, Polyline, TileLayer } = Mod;
  const center: [number, number] = [geo[0].lat, geo[0].lng];
  const path = geo.map((entry) => [entry.lat, entry.lng] as [number, number]);

  return (
    <MapContainer center={center} zoom={zoomLevel} className="h-full w-full" scrollWheelZoom={false}>
      <TileLayer
        attribution={MAP_TILE_ATTRIBUTION}
        maxZoom={MAP_TILE_MAX_ZOOM}
        url={MAP_TILE_URL}
        {...MAP_TILE_POLICY_OPTIONS}
      />
      <Polyline positions={path} pathOptions={{ color: "#0ea5e9", weight: 3, dashArray: "6 6" }} />
      {geo.map((entry, index) => {
        const icon = L.divIcon({
          className: "",
          html: `<div style="display:grid;place-items:center;width:28px;height:28px;border-radius:999px;background:oklch(0.7 0.15 220);color:white;font-weight:700;font-size:11px;border:2px solid white;box-shadow:0 4px 10px rgba(0,0,0,0.3);">${index + 1}</div>`,
          iconSize: [28, 28],
          iconAnchor: [14, 14],
        });
        return <Marker key={entry.id} position={[entry.lat, entry.lng]} icon={icon} />;
      })}
    </MapContainer>
  );
}

// recap-media-map-fix
async function geocodeRecapLocation(city?: string | null, country?: string | null) {
  // Géocodage côté serveur : villes connues de GlobeLink, sinon Nominatim
  // (cache, une requête par seconde au plus). Plus d'appel direct à Open-Meteo.
  const query = String(city ?? "").trim() || String(country ?? "").trim();
  if (!query) return null;
  try {
    const result = await geocodeDestinationLocation({
      data: { city: query, country: String(country ?? "").trim() },
    });
    return result ? { lat: result.lat, lng: result.lng } : null;
  } catch {
    return null;
  }
}

function RecapDialog({
  open,
  onOpenChange,
  trip,
  entries,
  expenses,
  days,
}: {
  open: boolean;
  onOpenChange: (value: boolean) => void;
  trip: any;
  entries: any[];
  expenses: any[];
  days: any[];
}) {
  const stats = (trip?.stats as any) ?? {};
  const recapGeocode = useServerFn(geocodePlaceLocation);
  const resolveRecapCoords = async (city?: string | null, country?: string | null) => {
    const rawCity = String(city ?? "").trim();
    const parts = rawCity.split(",").map((part) => part.trim()).filter(Boolean);
    const normalizedCity = parts[0] || String(trip?.city ?? "").trim();
    const normalizedCountry =
      String(country ?? "").trim() ||
      (parts.length > 1 ? parts[parts.length - 1] : "") ||
      String(trip?.country ?? "").trim();

    if (normalizedCity && normalizedCountry) {
      try {
        const result = await recapGeocode({ data: { city: normalizedCity, country: normalizedCountry } });
        if (Number.isFinite(result?.lat) && Number.isFinite(result?.lng)) {
          return { lat: Number(result.lat), lng: Number(result.lng) };
        }
      } catch {
        // Fall back to the lightweight browser geocoder below.
      }
    }

    return geocodeRecapLocation(normalizedCity || city, normalizedCountry || country);
  };
  const actualExpenseTotal = useMemo(
    () =>
      expenses
        .filter((expense) => expense.category !== "Prévision IA+")
        .reduce((sum, expense) => sum + Number(expense.amount || 0), 0),
    [expenses],
  );
  const photos = useMemo(() => {
    const all: string[] = [];
    entries.forEach((entry) => {
      (entry.media_urls ?? []).forEach((media: string) => {
        if (!/\.(mp4|webm|mov)(?:$|\?)/i.test(media) && !all.includes(media)) all.push(media);
      });
      if (entry.image_url && !all.includes(entry.image_url)) all.push(entry.image_url);
    });
    return all.slice(0, 12);
  }, [entries]);
  const [resolvedPhotos, setResolvedPhotos] = useState<string[]>([]);
  const [mapEntries, setMapEntries] = useState<any[]>(entries);
  const coverFallback = useMemo(
    () => resolvedDestinationCover(trip?.cover_url, trip?.country, trip?.city),
    [trip?.cover_url, trip?.country, trip?.city],
  );
  const heroImages = resolvedPhotos.length > 0 ? resolvedPhotos : coverFallback ? [coverFallback] : [];

  useEffect(() => {
    let active = true;
    if (!open || photos.length === 0) {
      setResolvedPhotos([]);
      return () => { active = false; };
    }
    void Promise.all(photos.map((photo) => getSignedMediaUrl(photo))).then((urls) => {
      if (!active) return;
      setResolvedPhotos(urls.filter((url): url is string => Boolean(url)));
    });
    return () => { active = false; };
  }, [open, photos]);

  useEffect(() => {
    let active = true;
    if (!open) return () => { active = false; };

    void (async () => {
      const enriched = await Promise.all(
        entries.map(async (entry) => {
          if (entry.lat != null && entry.lng != null) return entry;
          if (!entry.city?.trim()) return entry;
          const coords = await resolveRecapCoords(entry.city, entry.country);
          if (!coords) return entry;
          void supabase
            .from("trip_entries")
            .update(coords)
            .eq("id", entry.id)
            .eq("trip_id", trip.id)
            .then(() => undefined);
          return { ...entry, ...coords };
        }),
      );

      if (!enriched.some((entry) => entry.lat != null && entry.lng != null)) {
        const fallback = await resolveRecapCoords(trip.city, trip.country);
        if (fallback) {
          enriched.push({
            id: `trip-destination-${trip.id}`,
            title: trip.title,
            city: trip.city,
            country: trip.country,
            ...fallback,
          });
        }
      }

      if (active) setMapEntries(enriched);
    })();

    return () => { active = false; };
  }, [open, entries, trip.id, trip.title, trip.city, trip.country]);

  const [slideIdx, setSlideIdx] = useState(0);
  useEffect(() => {
    setSlideIdx(0);
    if (!open || heroImages.length <= 1) return;
    const timer = setInterval(() => setSlideIdx((index) => (index + 1) % heroImages.length), 2500);
    return () => clearInterval(timer);
  }, [open, heroImages.length]);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90vh] max-w-3xl overflow-y-auto p-0">
        <div className="relative aspect-[16/9] overflow-hidden bg-black">
          <div className="absolute inset-0 grid place-items-center gradient-hero text-6xl text-white">🌍</div>
          {heroImages.map((photo, index) => (
            <img
              key={`recap-hero-${photo}-${index}`}
              src={photo}
              alt=""
              onError={(event) => { event.currentTarget.style.display = "none"; }}
              className={`absolute inset-0 h-full w-full object-cover transition-all duration-1000 ${
                index === slideIdx ? "scale-105 opacity-100" : "scale-100 opacity-0"
              }`}
            />
          ))}
          <div className="absolute inset-0 bg-gradient-to-t from-black/80 via-black/20 to-transparent" />
          <div className="absolute inset-x-0 bottom-0 p-6 text-white">
            <div className="text-xs uppercase tracking-[0.3em] opacity-80">Ton souvenir</div>
            <h2 className="mt-1 font-display text-4xl">{trip.title}</h2>
            <p className="opacity-80">{[trip.city, trip.country].filter(Boolean).join(", ")}</p>
          </div>
        </div>

        <div className="grid grid-cols-2 gap-3 p-6 md:grid-cols-4">
          <RecapStat label="Distance" value={`${stats.distance_km ?? 0} km`} icon="🛣️" />
          <RecapStat label="Pays" value={String(stats.countries_count ?? 1)} icon="🌍" />
          <RecapStat label="Étapes" value={String(stats.entries_count ?? entries.length)} icon="📍" />
          <RecapStat label="Jours" value={String(stats.days_count ?? days.length)} icon="📅" />
          <RecapStat label="Photos" value={String(stats.photos_count ?? photos.length)} icon="📸" />
          <RecapStat
            label="Dépensé"
            value={`${actualExpenseTotal.toFixed(0)} €`}
            icon="💶"
          />
          <RecapStat label="Activités" value={String(stats.activities_count ?? 0)} icon="⚡" />
          <RecapStat label="Restos" value={String(stats.restaurants_count ?? 0)} icon="🍽️" />
        </div>

        <div className="mx-6 h-64 overflow-hidden rounded-2xl border border-border">
          <ClientOnly fallback={<div className="h-full bg-secondary" />}>
            <TripRouteMap entries={mapEntries} zoomLevel={4} />
          </ClientOnly>
        </div>

        {trip.summary && (
          <div className="p-6">
            <h3 className="mb-3 flex items-center gap-2 font-display text-2xl">
              <Sparkles className="h-5 w-5 text-accent" /> Résumé
            </h3>
            <div className="md-body prose prose-sm max-w-none dark:prose-invert">
              <ReactMarkdown>{trip.summary}</ReactMarkdown>
            </div>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}

function RecapStat({ label, value, icon }: { label: string; value: string; icon: string }) {
  return (
    <div className="rounded-2xl border border-border bg-card p-3 text-center">
      <div className="text-xl">{icon}</div>
      <div className="mt-1 font-display text-xl">{value}</div>
      <div className="text-[10px] uppercase tracking-wider text-muted-foreground">{label}</div>
    </div>
  );
}
