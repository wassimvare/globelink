// Administration > Catalogue web : sources ouvertes (activation, quotas,
// conditions MET Norway, flux RSS, synchronisation manuelle et planifiée).
import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { Clock, ExternalLink, Plus, RefreshCw, Rss, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import {
  adminConfigureOpenSourcesCron,
  adminDeleteRssFeed,
  adminListOpenSources,
  adminTriggerOpenSourcesSync,
  adminUpdateOpenSource,
  adminUpsertRssFeed,
} from "@/lib/admin.functions";
import {
  DATATOURISME_KEY_URL,
  MET_TERMS_URL,
  OPEN_SOURCES,
  type OpenSourceName,
  SOURCE_INFO,
  SOURCE_QUOTA_LIMITS,
} from "@/lib/catalog/source-settings";

type Area = { id: string; city: string; country: string };
type Run = {
  id: string;
  started_at: string;
  status: string;
  run_kind?: string | null;
  imported_count?: number | null;
  errors?: Array<{ provider?: string; area?: string; message?: string }> | null;
  metadata?: Record<string, any> | null;
};
type SettingRow = {
  source: OpenSourceName;
  enabled: boolean;
  per_run_quota: number;
  contact: string;
  languages: string[] | null;
  terms_accepted_at: string | null;
  store_photos?: boolean;
  last_run_at: string | null;
  last_status: string | null;
  last_error: string | null;
};
type FeedRow = {
  id: string;
  url: string;
  title: string;
  author: string | null;
  license: string;
  license_url: string | null;
  area_id: string | null;
  enabled: boolean;
  last_fetched_at: string | null;
  last_status: string | null;
  last_error: string | null;
};
type SourcesData = {
  schemaReady: boolean;
  datatourismeKeyConfigured?: boolean;
  settings: SettingRow[];
  feeds: FeedRow[];
};

const STATUS_LABEL: Record<string, string> = {
  success: "OK",
  partial: "Partiel",
  failed: "Échec",
  skipped: "Ignoré",
  running: "En cours",
};

function SourceCard({
  row,
  onSaved,
  keyConfigured = false,
}: {
  row: SettingRow;
  onSaved: () => void;
  keyConfigured?: boolean;
}) {
  const source = row.source as OpenSourceName;
  const info = SOURCE_INFO[source];
  const update = useServerFn(adminUpdateOpenSource);
  const [enabled, setEnabled] = useState(row.enabled);
  const [quota, setQuota] = useState(String(row.per_run_quota));
  const [contact, setContact] = useState(row.contact);
  const [acceptTerms, setAcceptTerms] = useState(Boolean(row.terms_accepted_at));
  const [storePhotos, setStorePhotos] = useState(Boolean(row.store_photos));
  const save = useMutation({
    mutationFn: () =>
      update({
        data: {
          source,
          enabled,
          perRunQuota: Number(quota),
          contact,
          acceptTerms,
          storePhotos,
          languages: row.languages ?? undefined,
        },
      }),
    onSuccess: () => {
      toast.success(`${info.label} : réglages enregistrés`);
      onSaved();
    },
    onError: (error: any) => toast.error(error.message),
  });
  const isMet = source === "met_norway";
  const isDatatourisme = source === "datatourisme";
  const usesContact = isMet || source === "wikivoyage" || source === "wikidata";

  return (
    <div className="rounded-xl border border-border bg-background/60 p-3">
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <p className="font-semibold">{info.label}</p>
          <p className="text-xs text-muted-foreground">{info.description}</p>
          <p className="mt-1 text-[11px] text-muted-foreground">
            Licence :{" "}
            {info.licenseUrl ? (
              <a
                href={info.licenseUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="underline"
              >
                {info.license}
              </a>
            ) : (
              info.license
            )}
          </p>
        </div>
        <Switch
          checked={enabled}
          onCheckedChange={setEnabled}
          aria-label={`Activer ${info.label}`}
          disabled={(isMet && !acceptTerms) || (isDatatourisme && !keyConfigured)}
        />
      </div>

      {!isMet && (
        <label className="mt-3 flex items-center gap-2 text-xs text-muted-foreground">
          <Input
            type="number"
            min={0}
            max={SOURCE_QUOTA_LIMITS[source]}
            value={quota}
            onChange={(event) => setQuota(event.target.value)}
            className="h-8 w-20"
          />
          {info.quotaLabel} (max {SOURCE_QUOTA_LIMITS[source]})
        </label>
      )}

      {usesContact && (
        <Input
          className="mt-2 h-8 text-xs"
          placeholder="Contact du robot (e-mail ou https://…)"
          value={contact}
          onChange={(event) => setContact(event.target.value)}
        />
      )}

      {isMet && (
        <div className="mt-2 rounded-lg border border-amber-500/40 bg-amber-500/10 p-2 text-xs">
          <p>
            Les{" "}
            <a
              href={MET_TERMS_URL}
              target="_blank"
              rel="noopener noreferrer"
              className="font-semibold underline"
            >
              conditions d'utilisation de MET Norway
            </a>{" "}
            sont un accord juridique qu'une personne responsable doit lire et accepter. Usage
            commercial autorisé ; attribution « MET Norway » affichée avec chaque prévision.
          </p>
          <label className="mt-2 flex items-start gap-2">
            <input
              type="checkbox"
              className="mt-0.5"
              checked={acceptTerms}
              onChange={(event) => {
                setAcceptTerms(event.target.checked);
                if (!event.target.checked) setEnabled(false);
              }}
            />
            <span>J'ai lu et j'accepte ces conditions au nom de GlobeLink.</span>
          </label>
          {row.terms_accepted_at && (
            <p className="mt-1 text-muted-foreground">
              Acceptées le {new Date(row.terms_accepted_at).toLocaleString()}
            </p>
          )}
        </div>
      )}

      {isDatatourisme && (
        <div className="mt-2 space-y-2 rounded-lg border border-border bg-secondary/40 p-2 text-xs">
          <p>
            Clé API :{" "}
            {keyConfigured ? (
              <Badge variant="secondary">configurée dans le coffre</Badge>
            ) : (
              <>
                <Badge variant="outline">absente</Badge>{" "}
                <a
                  href={DATATOURISME_KEY_URL}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="underline"
                >
                  demander une clé gratuite
                </a>
                , puis la ranger sur le Raspberry (docs/activites-photos.md).
              </>
            )}
          </p>
          <label className="flex items-start gap-2">
            <input
              type="checkbox"
              className="mt-0.5"
              checked={storePhotos}
              onChange={(event) => setStorePhotos(event.target.checked)}
            />
            <span>
              Copier dans le stockage les photos dont la fiche déclare des droits ouverts (Licence
              Ouverte, CC0, CC BY, CC BY-SA, domaine public), avec leur crédit. Les autres photos ne
              sont jamais utilisées.
            </span>
          </label>
        </div>
      )}

      <div className="mt-3 flex items-center justify-between gap-2">
        <p className="text-[11px] text-muted-foreground">
          {row.last_run_at
            ? `Dernier passage ${new Date(row.last_run_at).toLocaleString()} · ${STATUS_LABEL[row.last_status ?? ""] ?? row.last_status ?? "—"}`
            : "Jamais exécutée"}
          {row.last_error && <span className="block text-destructive">{row.last_error}</span>}
        </p>
        <Button size="sm" variant="outline" onClick={() => save.mutate()} disabled={save.isPending}>
          Enregistrer
        </Button>
      </div>
    </div>
  );
}

const EMPTY_FEED = { url: "", title: "", author: "", license: "", licenseUrl: "", areaId: "" };

export function OpenSourcesPanel({ areas, runs }: { areas: Area[]; runs: Run[] }) {
  const qc = useQueryClient();
  const list = useServerFn(adminListOpenSources);
  const upsertFeed = useServerFn(adminUpsertRssFeed);
  const deleteFeed = useServerFn(adminDeleteRssFeed);
  const triggerSync = useServerFn(adminTriggerOpenSourcesSync);
  const configureCron = useServerFn(adminConfigureOpenSourcesCron);
  const [feedForm, setFeedForm] = useState(EMPTY_FEED);
  const { data, isLoading } = useQuery<SourcesData>({
    queryKey: ["admin-open-sources"],
    queryFn: () => list() as Promise<SourcesData>,
  });
  const refresh = () => qc.invalidateQueries({ queryKey: ["admin-open-sources"] });

  const sync = useMutation({
    mutationFn: () => triggerSync(),
    onSuccess: (result: any) => {
      const errors = Array.isArray(result?.errors) ? result.errors.length : 0;
      toast.success(
        `Sources ouvertes : ${result?.imported ?? 0} fiches, ${result?.guides ?? 0} guides${errors ? `, ${errors} erreur(s)` : ""}`,
      );
      refresh();
      qc.invalidateQueries({ queryKey: ["admin-catalog-items"] });
      qc.invalidateQueries({ queryKey: ["admin-catalog-runs"] });
    },
    onError: (error: any) => toast.error(error.message),
  });
  const cron = useMutation({
    mutationFn: () => configureCron(),
    onSuccess: () => toast.success("Sources ouvertes planifiées chaque jour à 05:25 UTC"),
    onError: (error: any) => toast.error(error.message),
  });
  const saveFeed = useMutation({
    mutationFn: (input: Record<string, unknown>) => upsertFeed({ data: input }),
    onSuccess: () => {
      toast.success("Flux enregistré");
      setFeedForm(EMPTY_FEED);
      refresh();
    },
    onError: (error: any) => toast.error(error.message),
  });
  const removeFeed = useMutation({
    mutationFn: (id: string) => deleteFeed({ data: { id } }),
    onSuccess: () => {
      toast.success("Flux retiré (les fiches déjà importées expireront d'elles-mêmes)");
      refresh();
    },
    onError: (error: any) => toast.error(error.message),
  });

  const openRuns = runs.filter((run) => run.run_kind === "open-sources").slice(0, 5);
  const settings = OPEN_SOURCES.map((source) =>
    data?.settings.find((row) => row.source === source),
  ).filter((row): row is SettingRow => Boolean(row));

  return (
    <section className="surface-card rounded-2xl p-4">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h2 className="font-display text-xl">Sources ouvertes</h2>
          <p className="mt-1 text-sm text-muted-foreground">
            Wikivoyage, Wikidata, OpenStreetMap, DATAtourisme, météo et flux RSS : API ouvertes
            uniquement, robot identifié, quotas réduits pour le Raspberry Pi. Chaque fiche garde sa
            source et sa licence.
          </p>
        </div>
        <div className="flex flex-col gap-2 sm:flex-row">
          <Button
            variant="outline"
            className="rounded-full"
            onClick={() => cron.mutate()}
            disabled={cron.isPending}
          >
            <Clock className="mr-2 h-4 w-4" /> Planifier (05:25 UTC)
          </Button>
          <Button
            className="rounded-full"
            onClick={() => sync.mutate()}
            disabled={sync.isPending || !data?.schemaReady}
          >
            <RefreshCw className={`mr-2 h-4 w-4 ${sync.isPending ? "animate-spin" : ""}`} />{" "}
            Synchroniser
          </Button>
        </div>
      </div>

      {isLoading ? (
        <p className="mt-4 text-sm text-muted-foreground">Chargement…</p>
      ) : !data?.schemaReady ? (
        <p className="mt-4 rounded-xl border border-dashed border-border p-3 text-sm text-muted-foreground">
          Migration « sources ouvertes » non appliquée sur la base : voir docs/zero-cost-search.md.
        </p>
      ) : (
        <>
          <div className="mt-4 grid gap-3 md:grid-cols-2 xl:grid-cols-3">
            {settings.map((row) => (
              // La clé change quand la base change : le formulaire repart des valeurs enregistrées.
              <SourceCard
                key={[
                  row.source,
                  row.enabled,
                  row.per_run_quota,
                  row.contact,
                  row.terms_accepted_at,
                  row.store_photos,
                  data.datatourismeKeyConfigured,
                ].join("|")}
                row={row}
                keyConfigured={Boolean(data.datatourismeKeyConfigured)}
                onSaved={refresh}
              />
            ))}
          </div>

          <div className="mt-5">
            <h3 className="flex items-center gap-2 font-semibold">
              <Rss className="h-4 w-4" /> Flux RSS d'offices de tourisme
            </h3>
            <p className="mt-1 text-xs text-muted-foreground">
              N'ajoutez que des flux dont la licence autorise la réutilisation. Le robot respecte
              robots.txt ; les fiches importées sont marquées « à vérifier » et expirent après 21
              jours.
            </p>
            <div className="mt-3 grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
              <Input
                placeholder="https://…/flux.xml"
                value={feedForm.url}
                onChange={(e) => setFeedForm({ ...feedForm, url: e.target.value })}
              />
              <Input
                placeholder="Titre"
                value={feedForm.title}
                onChange={(e) => setFeedForm({ ...feedForm, title: e.target.value })}
              />
              <Input
                placeholder="Auteur / éditeur"
                value={feedForm.author}
                onChange={(e) => setFeedForm({ ...feedForm, author: e.target.value })}
              />
              <Input
                placeholder="Licence (ex. Licence Ouverte 2.0)"
                value={feedForm.license}
                onChange={(e) => setFeedForm({ ...feedForm, license: e.target.value })}
              />
              <Input
                placeholder="Lien de la licence (https://…)"
                value={feedForm.licenseUrl}
                onChange={(e) => setFeedForm({ ...feedForm, licenseUrl: e.target.value })}
              />
              <select
                value={feedForm.areaId}
                onChange={(e) => setFeedForm({ ...feedForm, areaId: e.target.value })}
                className="h-10 rounded-xl border border-border bg-card px-3 text-sm"
                aria-label="Zone du flux"
              >
                <option value="">Sans zone</option>
                {areas.map((area) => (
                  <option key={area.id} value={area.id}>
                    {area.city}, {area.country}
                  </option>
                ))}
              </select>
            </div>
            <Button
              className="mt-2"
              size="sm"
              onClick={() => saveFeed.mutate({ ...feedForm, enabled: false })}
              disabled={saveFeed.isPending || !feedForm.url || !feedForm.title || !feedForm.license}
            >
              <Plus className="mr-1 h-4 w-4" /> Ajouter (désactivé)
            </Button>
            <div className="mt-3 space-y-2">
              {data.feeds.map((feed) => (
                <div
                  key={feed.id}
                  className="flex flex-col gap-2 rounded-xl border border-border bg-background/60 p-3 sm:flex-row sm:items-center"
                >
                  <div className="min-w-0 flex-1">
                    <p className="truncate font-semibold">
                      {feed.title} <Badge variant="outline">{feed.license}</Badge>
                    </p>
                    <p className="truncate text-xs text-muted-foreground">{feed.url}</p>
                    <p className="text-[11px] text-muted-foreground">
                      {feed.last_fetched_at
                        ? `Lu le ${new Date(feed.last_fetched_at).toLocaleString()} · ${STATUS_LABEL[feed.last_status ?? ""] ?? feed.last_status}`
                        : "Jamais lu"}
                      {feed.last_error && (
                        <span className="block text-destructive">{feed.last_error}</span>
                      )}
                    </p>
                  </div>
                  <Switch
                    checked={feed.enabled}
                    aria-label={`Activer ${feed.title}`}
                    onCheckedChange={(checked) =>
                      saveFeed.mutate({
                        id: feed.id,
                        url: feed.url,
                        title: feed.title,
                        author: feed.author,
                        license: feed.license,
                        licenseUrl: feed.license_url,
                        areaId: feed.area_id,
                        enabled: checked,
                      })
                    }
                  />
                  <Button asChild size="icon" variant="ghost" aria-label="Ouvrir le flux">
                    <a href={feed.url} target="_blank" rel="noopener noreferrer">
                      <ExternalLink className="h-4 w-4" />
                    </a>
                  </Button>
                  <Button
                    size="icon"
                    variant="ghost"
                    aria-label="Retirer le flux"
                    onClick={() =>
                      confirm(`Retirer le flux « ${feed.title} » ?`) && removeFeed.mutate(feed.id)
                    }
                  >
                    <Trash2 className="h-4 w-4" />
                  </Button>
                </div>
              ))}
            </div>
          </div>
        </>
      )}

      {openRuns.length > 0 && (
        <div className="mt-5">
          <h3 className="font-semibold">Journal des passages</h3>
          <ul className="mt-2 space-y-1 text-xs text-muted-foreground">
            {openRuns.map((run) => (
              <li key={run.id} className="rounded-lg border border-border bg-background/60 p-2">
                {new Date(run.started_at).toLocaleString()} ·{" "}
                {STATUS_LABEL[run.status] ?? run.status} · {run.imported_count ?? 0} fiches
                {run.metadata?.guides ? ` · ${run.metadata.guides} guides` : ""}
                {run.metadata?.enriched ? ` · ${run.metadata.enriched} enrichies` : ""}
                {(run.errors ?? []).slice(0, 3).map((error, index) => (
                  <span key={index} className="block text-destructive">
                    {[error.provider, error.area].filter(Boolean).join(" · ")} : {error.message}
                  </span>
                ))}
              </li>
            ))}
          </ul>
        </div>
      )}
    </section>
  );
}
