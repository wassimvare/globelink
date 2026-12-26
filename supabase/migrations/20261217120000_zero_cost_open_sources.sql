-- GlobeLink zéro coût — étape 4 : sources ouvertes du catalogue.
-- Wikivoyage (CC BY-SA 4.0), Wikidata (CC0), OpenStreetMap/Overpass (ODbL),
-- météo MET Norway à la demande (CC BY 4.0) et flux RSS optionnels.
-- Migration idempotente : aucune donnée existante n'est modifiée ni supprimée.
-- Rollback : supabase/rollback/20261217120000_zero_cost_open_sources.down.sql

-- 1. Activation et quotas de chaque source (Administration > Catalogue web).
create table if not exists public.catalog_source_settings (
  source text primary key
    check (source in ('openstreetmap', 'wikivoyage', 'wikidata', 'met_norway', 'tourism_rss')),
  enabled boolean not null default false,
  per_run_quota integer not null default 2 check (per_run_quota between 0 and 50),
  config jsonb not null default '{}'::jsonb,
  terms_accepted_at timestamptz,
  terms_accepted_by uuid references auth.users(id) on delete set null,
  last_run_at timestamptz,
  last_status text check (last_status is null or last_status in ('success', 'partial', 'failed', 'skipped')),
  last_error text,
  updated_at timestamptz not null default now()
);

-- Valeurs par défaut adaptées au Raspberry Pi 4 et aux politiques d'usage :
-- OSM 4 zones par passage (rotation existante), Wikivoyage 2 zones (fr + en),
-- Wikidata 2 zones + 50 fiches, RSS 5 flux. MET Norway et RSS restent coupés.
insert into public.catalog_source_settings (source, enabled, per_run_quota, config)
values
  ('openstreetmap', true, 4, '{"license": "ODbL 1.0"}'::jsonb),
  ('wikivoyage', true, 2, '{"languages": ["fr", "en"], "license": "CC BY-SA 4.0"}'::jsonb),
  ('wikidata', true, 2, '{"enrich_batch": 50, "license": "CC0 1.0"}'::jsonb),
  ('met_norway', false, 0, '{"license": "CC BY 4.0", "contact": ""}'::jsonb),
  ('tourism_rss', false, 5, '{"license": "selon chaque flux"}'::jsonb)
on conflict (source) do nothing;

-- 2. Flux RSS d'offices de tourisme, ajoutés un par un par l'administrateur.
create table if not exists public.catalog_rss_feeds (
  id uuid primary key default gen_random_uuid(),
  url text not null check (url ~ '^https://' and char_length(url) <= 1000),
  title text not null check (char_length(title) between 2 and 120),
  author text check (author is null or char_length(author) <= 120),
  license text not null check (char_length(license) between 2 and 80),
  license_url text check (license_url is null or license_url ~ '^https://'),
  area_id uuid references public.catalog_search_areas(id) on delete set null,
  enabled boolean not null default false,
  last_fetched_at timestamptz,
  last_status text,
  last_error text,
  created_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create unique index if not exists catalog_rss_feeds_url_uidx on public.catalog_rss_feeds (lower(url));

-- 3. Fiche de ville (Wikidata, CC0) et guides pratiques (Wikivoyage, CC BY-SA).
create table if not exists public.catalog_area_facts (
  area_id uuid primary key references public.catalog_search_areas(id) on delete cascade,
  wikidata_id text not null check (wikidata_id ~ '^Q[0-9]+$'),
  label text not null,
  population bigint,
  currency text,
  currency_code text,
  languages text[] not null default '{}',
  timezones text[] not null default '{}',
  official_website text check (official_website is null or official_website ~ '^https://'),
  wikivoyage_titles jsonb not null default '{}'::jsonb,
  source_url text not null,
  license text not null default 'CC0 1.0',
  fetched_at timestamptz not null default now(),
  valid_until timestamptz
);

create table if not exists public.catalog_area_guides (
  area_id uuid not null references public.catalog_search_areas(id) on delete cascade,
  lang text not null check (lang in ('fr', 'en')),
  section text not null check (section in ('get_in', 'get_around')),
  heading text not null,
  body text not null check (char_length(body) <= 4000),
  page_title text not null,
  source_url text not null check (source_url ~ '^https://'),
  history_url text check (history_url is null or history_url ~ '^https://'),
  revision_id bigint,
  authors text not null default 'Contributeurs Wikivoyage',
  license text not null default 'CC BY-SA 4.0',
  license_url text not null default 'https://creativecommons.org/licenses/by-sa/4.0/',
  fetched_at timestamptz not null default now(),
  valid_until timestamptz,
  primary key (area_id, lang, section)
);

-- 4. Cache des prévisions MET Norway (service uniquement, jamais exposé).
create table if not exists public.weather_forecast_cache (
  cache_key text primary key check (char_length(cache_key) <= 40),
  latitude double precision not null check (latitude between -90 and 90),
  longitude double precision not null check (longitude between -180 and 180),
  payload jsonb not null,
  expires_at timestamptz not null,
  last_modified text,
  fetched_at timestamptz not null default now()
);
create index if not exists weather_forecast_cache_expires_idx on public.weather_forecast_cache (expires_at);

-- 5. Rotation par source et type de passage (catalogue existant ou sources ouvertes).
alter table public.catalog_search_areas
  add column if not exists source_state jsonb not null default '{}'::jsonb;
alter table public.catalog_sync_runs
  add column if not exists run_kind text not null default 'catalog';
do $$
begin
  if not exists (
    select 1 from pg_constraint where conname = 'catalog_sync_runs_run_kind_check'
  ) then
    alter table public.catalog_sync_runs
      add constraint catalog_sync_runs_run_kind_check check (run_kind in ('catalog', 'open-sources'));
  end if;
end $$;
create index if not exists catalog_sync_runs_kind_started_idx
  on public.catalog_sync_runs (run_kind, started_at desc);

-- 6. Droits : tout passe par le serveur (service_role) ; lecture admin, et
-- lecture publique des seules informations publiées (fiche ville, guides).
alter table public.catalog_source_settings enable row level security;
alter table public.catalog_rss_feeds enable row level security;
alter table public.catalog_area_facts enable row level security;
alter table public.catalog_area_guides enable row level security;
alter table public.weather_forecast_cache enable row level security;

revoke all on public.catalog_source_settings, public.catalog_rss_feeds, public.catalog_area_facts,
  public.catalog_area_guides, public.weather_forecast_cache from anon, authenticated;
grant all on public.catalog_source_settings, public.catalog_rss_feeds, public.catalog_area_facts,
  public.catalog_area_guides, public.weather_forecast_cache to service_role;
grant select on public.catalog_source_settings, public.catalog_rss_feeds to authenticated;
grant select on public.catalog_area_facts, public.catalog_area_guides to anon, authenticated;

drop policy if exists "admins read source settings" on public.catalog_source_settings;
create policy "admins read source settings"
  on public.catalog_source_settings for select to authenticated
  using (private.is_admin(auth.uid()));

drop policy if exists "admins read rss feeds" on public.catalog_rss_feeds;
create policy "admins read rss feeds"
  on public.catalog_rss_feeds for select to authenticated
  using (private.is_admin(auth.uid()));

-- Les admins modifient réglages et flux même sans clé service_role côté
-- serveur (lancement local) ; les champs sensibles restent contrôlés par
-- les fonctions serveur (validation, audit).
grant update on public.catalog_source_settings to authenticated;
grant insert, update, delete on public.catalog_rss_feeds to authenticated;

drop policy if exists "admins update source settings" on public.catalog_source_settings;
create policy "admins update source settings"
  on public.catalog_source_settings for update to authenticated
  using (private.is_admin(auth.uid()))
  with check (private.is_admin(auth.uid()));

drop policy if exists "admins manage rss feeds" on public.catalog_rss_feeds;
create policy "admins manage rss feeds"
  on public.catalog_rss_feeds for all to authenticated
  using (private.is_admin(auth.uid()))
  with check (private.is_admin(auth.uid()));

drop policy if exists "public reads area facts" on public.catalog_area_facts;
create policy "public reads area facts"
  on public.catalog_area_facts for select to anon, authenticated
  using (valid_until is null or valid_until > now());

drop policy if exists "public reads area guides" on public.catalog_area_guides;
create policy "public reads area guides"
  on public.catalog_area_guides for select to anon, authenticated
  using (valid_until is null or valid_until > now());

drop trigger if exists set_catalog_rss_feeds_updated_at on public.catalog_rss_feeds;
create trigger set_catalog_rss_feeds_updated_at
before update on public.catalog_rss_feeds
for each row execute function public.set_catalog_updated_at();

drop trigger if exists set_catalog_source_settings_updated_at on public.catalog_source_settings;
create trigger set_catalog_source_settings_updated_at
before update on public.catalog_source_settings
for each row execute function public.set_catalog_updated_at();

-- 7. Infos pratiques d'une ville pour le moteur de recherche (lecture publique).
-- security definer : renvoie uniquement la ville, le pays et les fiches
-- publiées, sans ouvrir la table des zones (coordonnées, état des sources).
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

-- 8. Nettoyage du cache météo expiré depuis plus de 7 jours (cache, pas de données utilisateur).
create or replace function public.cleanup_weather_forecast_cache()
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  removed integer;
begin
  delete from public.weather_forecast_cache where expires_at < now() - interval '7 days';
  get diagnostics removed = row_count;
  return removed;
end;
$$;
revoke all on function public.cleanup_weather_forecast_cache() from public, anon, authenticated;
grant execute on function public.cleanup_weather_forecast_cache() to service_role;

-- 9. Planification quotidienne des sources ouvertes à 05:25, décalée des
-- tâches existantes (04:15 catalogue, 04:45 médias). Réutilise les secrets
-- du Vault créés par configure_catalog_daily_cron.
create or replace function public.configure_catalog_open_sources_cron(p_schedule text default '25 5 * * *')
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
  if p_schedule <> '25 5 * * *' then
    raise exception 'only the fixed daily schedule is allowed';
  end if;
  if not exists (select 1 from vault.decrypted_secrets where name = 'globelink_catalog_sync_secret') then
    raise exception 'configure catalog cron first';
  end if;
  select jobid into v_job_id from cron.job where jobname = 'globelink-daily-open-sources' limit 1;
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
      body := jsonb_build_object('mode', 'open-sources', 'triggerSource', 'cron'),
      timeout_milliseconds := 150000
    ) as request_id;
  $command$;
  select cron.schedule('globelink-daily-open-sources', p_schedule, v_command) into v_job_id;
  return v_job_id;
end;
$$;
revoke all on function public.configure_catalog_open_sources_cron(text) from public, anon, authenticated;
grant execute on function public.configure_catalog_open_sources_cron(text) to service_role;
