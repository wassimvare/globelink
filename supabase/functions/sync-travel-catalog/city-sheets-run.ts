// Passage « fiches villes » (cron 05:55, ou bouton admin) : régénère seulement
// les zones dont les données sources ont changé (empreinte calculée par
// PostgreSQL), dans la limite du quota par passage. Journal dans
// catalog_sync_runs (run_kind = city-sheets). Aucun appel réseau externe.

import {
  buildCitySheet,
  CITY_SHEET_GENERATOR_VERSION,
  CITY_SHEET_LICENSE,
  citySheetHash,
  citySheetSlug,
  type CitySheetInputs,
  type SheetLang,
} from "./city-sheets.ts";

export const CITY_SHEET_LANGS: SheetLang[] = ["fr", "en"];
export const CITY_SHEETS_MAX_QUOTA = 50;

export type CitySheetSourceRow = {
  area_id: string;
  city: string;
  country: string | null;
  country_code: string | null;
  signature: string;
  sheets: Partial<
    Record<
      SheetLang,
      { signature: string; version: number; hash: string; generated_at: string | null }
    >
  > | null;
};

export type CitySheetsResult = {
  areas: number;
  stale: number;
  generated: number;
  unchanged: number;
  unpublished: number;
  errors: Array<{ area: string; message: string }>;
};

function cleanError(error: unknown) {
  const message = error instanceof Error ? error.message : String(error ?? "");
  return message.replace(/\s+/g, " ").trim().slice(0, 240) || "erreur inconnue";
}

/** Une zone est à refaire si une langue manque, a une autre empreinte ou une autre version. */
export function isCitySheetStale(row: CitySheetSourceRow, version = CITY_SHEET_GENERATOR_VERSION) {
  return CITY_SHEET_LANGS.some((lang) => {
    const sheet = row.sheets?.[lang];
    return !sheet || sheet.signature !== row.signature || Number(sheet.version) !== version;
  });
}

/** Zones à régénérer : jamais générées d'abord, puis les plus anciennes ; quota borné. */
export function planCitySheets(
  rows: CitySheetSourceRow[],
  quota: number,
  version = CITY_SHEET_GENERATOR_VERSION,
) {
  const limit = Math.max(0, Math.min(CITY_SHEETS_MAX_QUOTA, Math.floor(quota)));
  const oldest = (row: CitySheetSourceRow) =>
    CITY_SHEET_LANGS.map((lang) => row.sheets?.[lang]?.generated_at ?? "").sort()[0] ?? "";
  return rows
    .filter((row) => isCitySheetStale(row, version))
    .sort((a, b) => oldest(a).localeCompare(oldest(b)) || a.city.localeCompare(b.city))
    .slice(0, limit);
}

/** Slugs uniques : le code pays départage deux villes homonymes. */
export function citySheetSlugs(rows: CitySheetSourceRow[]) {
  const counts = new Map<string, number>();
  for (const row of rows) {
    const base = citySheetSlug(row.city);
    counts.set(base, (counts.get(base) ?? 0) + 1);
  }
  return new Map(
    rows.map((row) => {
      const base = citySheetSlug(row.city);
      return [row.area_id, citySheetSlug(row.city, row.country_code, (counts.get(base) ?? 0) > 1)];
    }),
  );
}

type Db = {
  rpc: (name: string, args?: Record<string, unknown>) => PromiseLike<{ data: any; error: any }>;
  from: (table: string) => any;
};

export async function runCitySheets(
  db: Db,
  options: { quota: number; now?: Date; version?: number },
): Promise<CitySheetsResult> {
  const now = options.now ?? new Date();
  const version = options.version ?? CITY_SHEET_GENERATOR_VERSION;
  const { data, error } = await db.rpc("catalog_city_sheet_sources");
  if (error) throw new Error(error.message ?? "catalog_city_sheet_sources");
  const rows = (Array.isArray(data) ? data : []) as CitySheetSourceRow[];
  const slugs = citySheetSlugs(rows);
  const plan = planCitySheets(rows, options.quota, version);
  const result: CitySheetsResult = {
    areas: rows.length,
    stale: rows.filter((row) => isCitySheetStale(row, version)).length,
    generated: 0,
    unchanged: 0,
    unpublished: 0,
    errors: [],
  };
  for (const row of plan) {
    try {
      const { data: inputs, error: inputError } = await db.rpc("catalog_city_sheet_inputs", {
        p_area_id: row.area_id,
      });
      if (inputError) throw new Error(inputError.message ?? "catalog_city_sheet_inputs");
      if (!inputs?.area) throw new Error("zone introuvable");
      for (const lang of CITY_SHEET_LANGS) {
        const built = buildCitySheet(inputs as CitySheetInputs, lang);
        const hash = await citySheetHash(built.content);
        const previous = row.sheets?.[lang];
        if (previous && previous.hash === hash && Number(previous.version) === version) {
          // Données relues mais contenu identique : on garde la fiche et sa date.
          const { error: touchError } = await db
            .from("catalog_city_sheets")
            .update({ source_signature: row.signature, checked_at: now.toISOString() })
            .eq("area_id", row.area_id)
            .eq("lang", lang);
          if (touchError) throw new Error(touchError.message);
          result.unchanged += 1;
          continue;
        }
        const { error: saveError } = await db.from("catalog_city_sheets").upsert(
          {
            area_id: row.area_id,
            lang,
            slug: slugs.get(row.area_id) ?? citySheetSlug(row.city),
            city: built.content.city,
            country: built.content.country,
            content: built.content,
            sections: built.sectionKeys,
            source_signature: row.signature,
            content_hash: hash,
            generator_version: version,
            published: built.publishable,
            data_updated_on: built.content.dataUpdatedOn,
            generated_at: now.toISOString(),
            checked_at: now.toISOString(),
            license: CITY_SHEET_LICENSE,
          },
          { onConflict: "area_id,lang" },
        );
        if (saveError) throw new Error(saveError.message);
        result.generated += 1;
        if (!built.publishable) result.unpublished += 1;
      }
    } catch (error) {
      result.errors.push({ area: row.city, message: cleanError(error) });
    }
  }
  return result;
}

const JSON_HEADERS = { "Content-Type": "application/json" };

function reply(body: Record<string, unknown>, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: JSON_HEADERS });
}

/** Mode « city-sheets » de sync-travel-catalog (cron ou administrateur). */
export async function handleCitySheets(
  db: Db,
  body: Record<string, unknown>,
  authMode: "admin" | "secret",
) {
  const { data: settings, error: settingsError } = await db
    .from("catalog_city_sheet_settings")
    .select("enabled,per_run_quota")
    .eq("id", true)
    .maybeSingle();
  if (settingsError || !settings)
    return reply({ error: "Migration 20261229120000_city_sheets non appliquée" }, 503);
  const force = body.force === true && authMode === "admin";
  if (!settings.enabled && !force) return reply({ ok: true, skipped: true, reason: "disabled" });

  const { data: running } = await db
    .from("catalog_sync_runs")
    .select("id")
    .eq("run_kind", "city-sheets")
    .eq("status", "running")
    .gte("started_at", new Date(Date.now() - 20 * 60_000).toISOString())
    .limit(1)
    .maybeSingle();
  if (running) return reply({ ok: true, skipped: true, reason: "already-running" });

  const triggerSource = authMode === "admin" ? "admin" : "cron";
  const { data: run, error: runError } = await db
    .from("catalog_sync_runs")
    .insert({ status: "running", trigger_source: triggerSource, run_kind: "city-sheets" })
    .select("id")
    .single();
  if (runError || !run) return reply({ error: runError?.message || "Cannot create run" }, 500);

  const finish = async (status: string, fields: Record<string, unknown>) => {
    const finishedAt = new Date().toISOString();
    await db
      .from("catalog_sync_runs")
      .update({ finished_at: finishedAt, status, ...fields })
      .eq("id", run.id);
    await db
      .from("catalog_city_sheet_settings")
      .update({
        last_run_at: finishedAt,
        last_status: status,
        last_error:
          Array.isArray(fields.errors) && fields.errors.length
            ? cleanError((fields.errors[0] as { message?: string }).message)
            : null,
      })
      .eq("id", true);
  };

  try {
    const result = await runCitySheets(db, { quota: Number(settings.per_run_quota) || 10 });
    const status =
      result.errors.length === 0
        ? "success"
        : result.generated + result.unchanged > 0
          ? "partial"
          : "failed";
    await finish(status, {
      imported_count: result.generated,
      updated_count: result.generated,
      skipped_count: result.unchanged,
      errors: result.errors,
      metadata: { mode: "city-sheets", ...result, errors: undefined },
    });
    return reply(
      { ok: status !== "failed", runId: run.id, status, ...result },
      status === "failed" ? 502 : 200,
    );
  } catch (error) {
    const message = cleanError(error);
    await finish("failed", { errors: [{ area: "system", message }] });
    return reply({ ok: false, runId: run.id, error: message }, 500);
  }
}
