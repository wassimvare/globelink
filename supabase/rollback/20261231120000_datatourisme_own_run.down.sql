-- Rollback de 20261231120000_datatourisme_own_run.sql.
begin;
select cron.unschedule(jobid) from cron.job where jobname = 'globelink-datatourisme';
drop function if exists public.configure_catalog_datatourisme_cron(text);
delete from public.catalog_sync_runs where run_kind = 'datatourisme';
alter table public.catalog_sync_runs drop constraint if exists catalog_sync_runs_run_kind_check;
alter table public.catalog_sync_runs
  add constraint catalog_sync_runs_run_kind_check
  check (run_kind in ('catalog', 'open-sources', 'city-sheets'));
commit;
