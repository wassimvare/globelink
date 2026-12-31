-- DATAtourisme dans son propre passage (mode « datatourisme »), deux fois par jour.
--
-- Au passage commun des sources ouvertes, DATAtourisme faisait dépasser la durée
-- qu'Edge Runtime auto-hébergé laisse à une fonction (« wall clock duration
-- reached », 31/12/2026). Son passage séparé a un budget de 35 s et reprend
-- là où il s'est arrêté au passage suivant.
--
-- Idempotente. Rollback : supabase/rollback/20261231120000_datatourisme_own_run.down.sql
-- À appliquer APRÈS 20261229120000_city_sheets.sql (qui redéfinit la même contrainte).

alter table public.catalog_sync_runs drop constraint if exists catalog_sync_runs_run_kind_check;
alter table public.catalog_sync_runs
  add constraint catalog_sync_runs_run_kind_check
  check (run_kind in ('catalog', 'open-sources', 'city-sheets', 'datatourisme'));

create or replace function public.configure_catalog_datatourisme_cron(p_schedule text default '40 5,17 * * *')
returns bigint
language plpgsql
security definer
set search_path = public, extensions, vault, cron, net
as $$
declare
  v_job_id bigint;
  v_command text;
begin
  if current_user not in ('postgres', 'service_role', 'supabase_admin') then
    raise exception 'service role required';
  end if;
  if p_schedule <> '40 5,17 * * *' then
    raise exception 'only the fixed schedule is allowed';
  end if;
  if not exists (select 1 from vault.decrypted_secrets where name = 'globelink_catalog_sync_secret') then
    raise exception 'configure catalog cron first';
  end if;
  select jobid into v_job_id from cron.job where jobname = 'globelink-datatourisme' limit 1;
  if v_job_id is not null then
    perform cron.unschedule(v_job_id);
  end if;
  v_command := $command$
    select net.http_post(
      url := (select decrypted_secret from vault.decrypted_secrets where name = 'globelink_catalog_project_url') || '/functions/v1/sync-travel-catalog',
      headers := jsonb_strip_nulls(jsonb_build_object(
        'Content-Type', 'application/json',
        'apikey', (select decrypted_secret from vault.decrypted_secrets where name = 'globelink_catalog_publishable_key'),
        'Authorization', case when (select decrypted_secret from vault.decrypted_secrets where name = 'globelink_catalog_publishable_key') like 'eyJ%' then 'Bearer ' || (select decrypted_secret from vault.decrypted_secrets where name = 'globelink_catalog_publishable_key') else null end,
        'x-catalog-sync-secret', (select decrypted_secret from vault.decrypted_secrets where name = 'globelink_catalog_sync_secret')
      )),
      body := jsonb_build_object('mode', 'datatourisme', 'triggerSource', 'cron'),
      timeout_milliseconds := 150000
    ) as request_id;
  $command$;
  select cron.schedule('globelink-datatourisme', p_schedule, v_command) into v_job_id;
  return v_job_id;
end;
$$;
revoke all on function public.configure_catalog_datatourisme_cron(text) from public, anon, authenticated;
grant execute on function public.configure_catalog_datatourisme_cron(text) to service_role;

-- Clôt les passages bloqués « running » laissés par les coupures du 31/12.
update public.catalog_sync_runs
set status = 'failed',
    finished_at = now(),
    errors = '[{"provider":"system","message":"Passage interrompu (limite de calcul ou de temps du serveur)"}]'::jsonb
where status = 'running'
  and started_at < now() - interval '20 minutes';
