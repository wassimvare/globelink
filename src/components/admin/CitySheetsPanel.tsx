// Administration > Catalogue web : fiches villes (activation, quota, passage
// manuel, liste des fiches et masquage). Les fiches sont assemblées par règles
// à partir des sources ouvertes déjà collectées ; aucune IA, aucun coût.
import { useState } from "react";
import { Link } from "@tanstack/react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { BookOpen, Eye, EyeOff, RefreshCw } from "lucide-react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import {
  adminGetCitySheets,
  adminSetCitySheetHidden,
  adminTriggerCitySheets,
  adminUpdateCitySheetSettings,
  CITY_SHEET_QUOTA_LIMIT,
  type AdminCitySheetRow,
} from "@/lib/catalog/city-sheets.functions";

type CitySheetsData = Awaited<ReturnType<typeof adminGetCitySheets>>;

export function CitySheetsPanel() {
  const qc = useQueryClient();
  const list = useServerFn(adminGetCitySheets);
  const update = useServerFn(adminUpdateCitySheetSettings);
  const trigger = useServerFn(adminTriggerCitySheets);
  const setHidden = useServerFn(adminSetCitySheetHidden);
  const { data, isLoading } = useQuery<CitySheetsData>({
    queryKey: ["admin-city-sheets"],
    queryFn: () => list(),
  });
  const refresh = () => qc.invalidateQueries({ queryKey: ["admin-city-sheets"] });
  const run = useMutation({
    mutationFn: () => trigger(),
    onSuccess: (result: any) => {
      toast.success(
        `Fiches villes : ${result?.generated ?? 0} générée(s), ${result?.unchanged ?? 0} inchangée(s)`,
      );
      refresh();
    },
    onError: (error: any) => toast.error(error.message),
  });
  const hide = useMutation({
    mutationFn: (sheet: AdminCitySheetRow) =>
      setHidden({ data: { areaId: sheet.area_id, lang: sheet.lang, hidden: !sheet.admin_hidden } }),
    onSuccess: refresh,
    onError: (error: any) => toast.error(error.message),
  });

  const sheets = data?.sheets ?? [];
  const published = sheets.filter((sheet) => sheet.published && !sheet.admin_hidden).length;

  return (
    <section className="surface-card rounded-2xl p-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h3 className="flex items-center gap-2 font-semibold">
            <BookOpen className="h-4 w-4 text-primary" /> Fiches villes
          </h3>
          <p className="mt-1 max-w-2xl text-xs text-muted-foreground">
            Chaque nuit à 05:55 UTC, une fiche par ville et par langue est assemblée par règles à
            partir des guides Wikivoyage, des faits Wikidata et des lieux du catalogue. Seules les
            villes dont les données ont changé sont refaites. Aucune IA, aucun appel externe.
          </p>
        </div>
        <Button
          size="sm"
          variant="outline"
          onClick={() => run.mutate()}
          disabled={run.isPending || !data?.schemaReady}
        >
          <RefreshCw className={`mr-1 h-3.5 w-3.5 ${run.isPending ? "animate-spin" : ""}`} />
          Générer maintenant
        </Button>
      </div>

      {isLoading ? (
        <p className="mt-3 text-xs text-muted-foreground">Chargement…</p>
      ) : !data?.schemaReady ? (
        <p className="mt-3 rounded-xl border border-dashed border-border p-3 text-xs text-muted-foreground">
          Migration 20261229120000_city_sheets non appliquée sur cette base (voir
          docs/fiches-villes.md).
        </p>
      ) : (
        <>
          {data.settings && (
            <SettingsForm
              key={`${data.settings.enabled}-${data.settings.per_run_quota}`}
              enabled={data.settings.enabled}
              quota={data.settings.per_run_quota}
              onSave={(values) => update({ data: values })}
              onSaved={refresh}
            />
          )}
          {data.settings?.last_run_at && (
            <p className="mt-2 text-xs text-muted-foreground">
              Dernier passage : {new Date(data.settings.last_run_at).toLocaleString()} · statut{" "}
              <strong className="text-foreground">{data.settings.last_status ?? "—"}</strong>
              {data.settings.last_error ? ` · ${data.settings.last_error}` : ""}
            </p>
          )}
          <p className="mt-3 text-xs text-muted-foreground">
            {published} fiche(s) publiée(s) sur {sheets.length}. Une fiche sans texte propre à la
            ville (seulement les liens officiels) reste non publiée.
          </p>
          {sheets.length > 0 && (
            <ul className="mt-2 max-h-80 divide-y divide-border overflow-y-auto rounded-xl border border-border">
              {sheets.map((sheet) => (
                <li
                  key={`${sheet.area_id}-${sheet.lang}`}
                  className="flex flex-wrap items-center gap-2 p-2 text-xs"
                >
                  <span className="font-medium text-foreground">{sheet.city}</span>
                  <Badge variant="outline">{sheet.lang.toUpperCase()}</Badge>
                  {sheet.admin_hidden ? (
                    <Badge variant="secondary">masquée</Badge>
                  ) : sheet.published ? (
                    <Badge>publiée</Badge>
                  ) : (
                    <Badge variant="secondary">non publiée</Badge>
                  )}
                  <span className="text-muted-foreground">{sheet.sections.length} rubrique(s)</span>
                  <span className="text-muted-foreground">
                    générée le {new Date(sheet.generated_at).toLocaleDateString()}
                  </span>
                  <span className="ml-auto flex items-center gap-1">
                    {sheet.published && !sheet.admin_hidden && (
                      <Link
                        to="/villes/$slug"
                        params={{ slug: sheet.slug }}
                        search={{ lang: sheet.lang }}
                        className="rounded-md px-2 py-1 text-primary hover:underline"
                      >
                        Voir
                      </Link>
                    )}
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={() => hide.mutate(sheet)}
                      disabled={hide.isPending}
                      aria-label={sheet.admin_hidden ? "Réafficher la fiche" : "Masquer la fiche"}
                    >
                      {sheet.admin_hidden ? (
                        <Eye className="h-3.5 w-3.5" />
                      ) : (
                        <EyeOff className="h-3.5 w-3.5" />
                      )}
                    </Button>
                  </span>
                </li>
              ))}
            </ul>
          )}
        </>
      )}
    </section>
  );
}

/** Réglages (activation, quota) : état local initialisé depuis la base. */
function SettingsForm(props: {
  enabled: boolean;
  quota: number;
  onSave: (values: { enabled: boolean; perRunQuota: number }) => Promise<unknown>;
  onSaved: () => void;
}) {
  const [enabled, setEnabled] = useState(props.enabled);
  const [quota, setQuota] = useState(String(props.quota));
  const save = useMutation({
    mutationFn: () => props.onSave({ enabled, perRunQuota: Number(quota) }),
    onSuccess: () => {
      toast.success("Fiches villes : réglages enregistrés");
      props.onSaved();
    },
    onError: (error: any) => toast.error(error.message),
  });
  return (
    <div className="mt-3 flex flex-wrap items-center gap-4 rounded-xl border border-border bg-background/60 p-3 text-sm">
      <label className="flex items-center gap-2">
        <Switch
          checked={enabled}
          onCheckedChange={setEnabled}
          aria-label="Activer les fiches villes"
        />
        Passage nocturne activé
      </label>
      <label className="flex items-center gap-2 text-xs text-muted-foreground">
        Zones par passage
        <Input
          type="number"
          min={1}
          max={CITY_SHEET_QUOTA_LIMIT}
          value={quota}
          onChange={(event) => setQuota(event.target.value)}
          className="h-8 w-20"
        />
      </label>
      <Button size="sm" onClick={() => save.mutate()} disabled={save.isPending}>
        Enregistrer
      </Button>
    </div>
  );
}
