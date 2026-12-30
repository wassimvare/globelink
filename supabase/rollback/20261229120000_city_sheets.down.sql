-- Annulation de 20261229120000_city_sheets.sql (fiches villes).
-- À lancer après une sauvegarde. Retire la tâche planifiée, les fonctions,
-- les fiches générées (recalculables à partir des sources) et leurs réglages.
-- Les guides Wikivoyage des nouvelles sections (introduction, comprendre,
-- climat, quartiers, sécurité) sont supprimés pour rétablir la contrainte
-- d'origine ; « Aller » et « Circuler » sont conservés. Les passages
-- « city-sheets » du journal sont supprimés pour la même raison.

begin;

do $$
declare
  v_job_id bigint;
begin
  if to_regclass('cron.job') is not null then
    select jobid into v_job_id from cron.job where jobname = 'globelink-daily-city-sheets' limit 1;
    if v_job_id is not null then
      perform cron.unschedule(v_job_id);
    end if;
  end if;
end $$;

drop function if exists public.configure_catalog_city_sheets_cron(text);
drop function if exists public.get_city_sheet(text, text);
drop function if exists public.catalog_city_sheet_inputs(uuid);
drop function if exists public.catalog_city_sheet_sources();

drop table if exists public.catalog_city_sheets;
drop table if exists public.catalog_city_sheet_settings;

delete from public.catalog_sync_runs where run_kind = 'city-sheets';
alter table public.catalog_sync_runs drop constraint if exists catalog_sync_runs_run_kind_check;
alter table public.catalog_sync_runs
  add constraint catalog_sync_runs_run_kind_check check (run_kind in ('catalog', 'open-sources'));

delete from public.catalog_area_guides where section not in ('get_in', 'get_around');
alter table public.catalog_area_guides drop constraint if exists catalog_area_guides_section_check;
alter table public.catalog_area_guides
  add constraint catalog_area_guides_section_check check (section in ('get_in', 'get_around'));

-- get_area_guide d'origine (20261217120000_zero_cost_open_sources.sql).
create or replace function public.get_area_guide(p_city text)
returns jsonb
language sql
stable
security definer
set search_path = public, pg_catalog
as $$
  with area as (
    select a.id, a.city, a.country
    from public.catalog_search_areas a
    where a.enabled = true
      and public.gl_norm(a.city) = public.gl_norm(p_city)
    order by a.priority
    limit 1
  )
  select jsonb_build_object(
    'city', area.city,
    'country', area.country,
    'facts', (
      select to_jsonb(f) - 'area_id'
      from public.catalog_area_facts f
      where f.area_id = area.id and (f.valid_until is null or f.valid_until > now())
    ),
    'guides', coalesce((
      select jsonb_agg(to_jsonb(g) - 'area_id' order by g.lang, g.section)
      from public.catalog_area_guides g
      where g.area_id = area.id and (g.valid_until is null or g.valid_until > now())
    ), '[]'::jsonb)
  )
  from area;
$$;
revoke all on function public.get_area_guide(text) from public;
grant execute on function public.get_area_guide(text) to anon, authenticated, service_role;

notify pgrst, 'reload schema';

commit;
