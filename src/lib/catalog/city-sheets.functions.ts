// Administration > Catalogue web : fiches villes (activation, quota, passage
// manuel, masquage d'une fiche). La lecture publique passe par la RPC
// get_city_sheet (src/lib/city-sheets/city-sheet.ts). Aucune IA, aucun appel externe.
import { createServerFn } from "@tanstack/react-start";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";

export const CITY_SHEET_QUOTA_LIMIT = 50;

async function assertAdmin(ctx: { supabase: any; userId: string }) {
  const { data, error } = await ctx.supabase
    .from("user_roles")
    .select("id")
    .eq("user_id", ctx.userId)
    .eq("role", "admin")
    .maybeSingle();
  if (error) throw new Error(error.message);
  if (!data) throw new Error("Forbidden: admin only");
}

async function adminDb(ctx: { supabase: any }) {
  // Comme admin.functions.ts : sans clé serveur, le client authentifié suffit,
  // car le rôle admin est vérifié avant et les règles RLS imposent la même chose.
  if (typeof process !== "undefined" && process.env.SUPABASE_SERVICE_ROLE_KEY) {
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    return supabaseAdmin as any;
  }
  return ctx.supabase as any;
}

async function audit(
  ctx: { supabase: any; userId: string },
  action: string,
  targetId: string,
  metadata: unknown,
) {
  const db = await adminDb(ctx);
  await db.from("admin_audit_log").insert({
    actor_id: ctx.userId,
    action,
    target_type: "catalog_city_sheet",
    target_id: targetId,
    metadata,
  });
}

export function validateCitySheetSettings(raw: unknown) {
  const input = (raw ?? {}) as Record<string, unknown>;
  const quota = Number(input.perRunQuota);
  if (typeof input.enabled !== "boolean") throw new Error("Activation invalide");
  if (!Number.isInteger(quota) || quota < 1 || quota > CITY_SHEET_QUOTA_LIMIT)
    throw new Error(`Quota entre 1 et ${CITY_SHEET_QUOTA_LIMIT} zones par passage`);
  return { enabled: input.enabled, perRunQuota: quota };
}

export function validateCitySheetVisibility(raw: unknown) {
  const input = (raw ?? {}) as Record<string, unknown>;
  const areaId = String(input.areaId ?? "");
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(areaId))
    throw new Error("Zone invalide");
  if (input.lang !== "fr" && input.lang !== "en") throw new Error("Langue invalide");
  if (typeof input.hidden !== "boolean") throw new Error("Visibilité invalide");
  return { areaId, lang: input.lang as "fr" | "en", hidden: input.hidden };
}

export type AdminCitySheetRow = {
  area_id: string;
  lang: "fr" | "en";
  slug: string;
  city: string;
  country: string | null;
  sections: string[];
  published: boolean;
  admin_hidden: boolean;
  generated_at: string;
  data_updated_on: string | null;
};

export const adminGetCitySheets = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    await assertAdmin(context);
    const db = await adminDb(context);
    const [settings, sheets] = await Promise.all([
      db
        .from("catalog_city_sheet_settings")
        .select("enabled,per_run_quota,last_run_at,last_status,last_error")
        .eq("id", true)
        .maybeSingle(),
      db
        .from("catalog_city_sheets")
        .select(
          "area_id,lang,slug,city,country,sections,published,admin_hidden,generated_at,data_updated_on",
        )
        .order("city", { ascending: true })
        .limit(500),
    ]);
    // Migration pas encore appliquée : l'interface l'indique au lieu d'échouer.
    if (settings.error || !settings.data)
      return { schemaReady: false, settings: null, sheets: [] as AdminCitySheetRow[] };
    return {
      schemaReady: true,
      settings: {
        enabled: Boolean(settings.data.enabled),
        per_run_quota: Number(settings.data.per_run_quota) || 10,
        last_run_at: (settings.data.last_run_at as string | null) ?? null,
        last_status: (settings.data.last_status as string | null) ?? null,
        last_error: (settings.data.last_error as string | null) ?? null,
      },
      sheets: ((sheets.data ?? []) as AdminCitySheetRow[]).map((sheet) => ({
        ...sheet,
        sections: Array.isArray(sheet.sections) ? sheet.sections.map(String) : [],
      })),
    };
  });

export const adminUpdateCitySheetSettings = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((raw: unknown) => validateCitySheetSettings(raw))
  .handler(async ({ data, context }) => {
    await assertAdmin(context);
    const db = await adminDb(context);
    const { error } = await db
      .from("catalog_city_sheet_settings")
      .update({ enabled: data.enabled, per_run_quota: data.perRunQuota })
      .eq("id", true);
    if (error) throw new Error(error.message);
    await audit(context, "catalog.city_sheets.settings", "settings", data);
    return { ok: true };
  });

export const adminSetCitySheetHidden = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((raw: unknown) => validateCitySheetVisibility(raw))
  .handler(async ({ data, context }) => {
    await assertAdmin(context);
    const db = await adminDb(context);
    const { error } = await db
      .from("catalog_city_sheets")
      .update({ admin_hidden: data.hidden })
      .eq("area_id", data.areaId)
      .eq("lang", data.lang);
    if (error) throw new Error(error.message);
    await audit(context, "catalog.city_sheets.visibility", `${data.areaId}:${data.lang}`, {
      hidden: data.hidden,
    });
    return { ok: true };
  });

export const adminTriggerCitySheets = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    await assertAdmin(context);
    const { data, error } = await context.supabase.functions.invoke("sync-travel-catalog", {
      body: { mode: "city-sheets", force: true, triggerSource: "admin" },
    });
    if (error) throw new Error(error.message);
    if (data?.ok === false) throw new Error(data.error ?? "La génération des fiches a échoué");
    await audit(context, "catalog.city_sheets.manual", data?.runId ?? "manual", {
      generated: data?.generated ?? 0,
      unchanged: data?.unchanged ?? 0,
      errors: Array.isArray(data?.errors) ? data.errors.length : 0,
    });
    return data ?? { ok: true };
  });
