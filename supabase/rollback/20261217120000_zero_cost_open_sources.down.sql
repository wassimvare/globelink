-- Rollback de 20261217120000_zero_cost_open_sources.sql.
-- Retire la tâche planifiée, les fonctions, les colonnes et les tables
-- ajoutées. Les tables supprimées ne contiennent que des données créées par
-- les nouveaux connecteurs (réglages, flux RSS, fiches de ville, guides,
-- cache météo) : sauvegardez-les avant si besoin (voir docs/zero-cost-search.md).
-- Les fiches Wikivoyage et RSS déjà importées dans external_catalog_items
-- ne sont PAS supprimées. Pour seulement les masquer, décommentez :
-- update public.external_catalog_items set published = false
--   where provider in ('wikivoyage', 'tourism-rss');
begin;
do $$
declare
  v_job_id bigint;
begin
  if to_regclass('cron.job') is not null then
    select jobid into v_job_id from cron.job where jobname = 'globelink-daily-open-sources' limit 1;
    if v_job_id is not null then
      perform cron.unschedule(v_job_id);
    end if;
  end if;
end $$;
drop function if exists public.configure_catalog_open_sources_cron(text);
drop function if exists public.cleanup_weather_forecast_cache();
drop function if exists public.get_area_guide(text);
drop index if exists public.catalog_sync_runs_kind_started_idx;
alter table if exists public.catalog_sync_runs drop constraint if exists catalog_sync_runs_run_kind_check;
alter table if exists public.catalog_sync_runs drop column if exists run_kind;
alter table if exists public.catalog_search_areas drop column if exists source_state;
drop table if exists public.weather_forecast_cache;
drop table if exists public.catalog_area_guides;
drop table if exists public.catalog_area_facts;
drop table if exists public.catalog_rss_feeds;
drop table if exists public.catalog_source_settings;
commit;
