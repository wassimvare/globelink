-- GlobeLink — fiches villes : une fiche par zone et par langue (fr, en),
-- assemblée chaque nuit par règles (sans IA) à partir des données ouvertes
-- déjà collectées : guides Wikivoyage (CC BY-SA 4.0), faits Wikidata (CC0) et
-- lieux du catalogue (OpenStreetMap ODbL, Wikivoyage, DATAtourisme).
-- Migration idempotente : aucune donnée existante n'est modifiée ni supprimée.
-- Rollback : supabase/rollback/20261229120000_city_sheets.down.sql
-- Prérequis : 20261217120000_zero_cost_open_sources.sql (guides, faits).

-- 1. Guides Wikivoyage : introduction, « Comprendre », climat, quartiers et
-- sécurité s'ajoutent à « Aller » et « Circuler ».
alter table public.catalog_area_guides
  drop constraint if exists catalog_area_guides_section_check;
alter table public.catalog_area_guides
  add constraint catalog_area_guides_section_check
  check (section in ('get_in', 'get_around', 'intro', 'understand', 'climate', 'districts', 'stay_safe'));

-- Les infos pratiques de la recherche ne lisent que « Aller » et « Circuler ».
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
      where g.area_id = area.id
        and g.section in ('get_in', 'get_around')
        and (g.valid_until is null or g.valid_until > now())
    ), '[]'::jsonb)
  )
  from area;
$$;
revoke all on function public.get_area_guide(text) from public;
grant execute on function public.get_area_guide(text) to anon, authenticated, service_role;

-- 2. Fiches villes.
create table if not exists public.catalog_city_sheets (
  area_id uuid not null references public.catalog_search_areas(id) on delete cascade,
  lang text not null check (lang in ('fr', 'en')),
  slug text not null check (slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$' and char_length(slug) <= 120),
  city text not null check (char_length(city) between 1 and 100),
  country text,
  content jsonb not null,
  sections text[] not null default '{}',
  source_signature text not null,
  content_hash text not null,
  generator_version integer not null,
  published boolean not null default false,
  admin_hidden boolean not null default false,
  data_updated_on date,
  generated_at timestamptz not null default now(),
  checked_at timestamptz not null default now(),
  license text not null default 'CC BY-SA 4.0',
  primary key (area_id, lang)
);
create index if not exists catalog_city_sheets_slug_idx on public.catalog_city_sheets (slug, lang);

-- 3. Activation et quota (Administration > Catalogue web). Coupé par défaut.
create table if not exists public.catalog_city_sheet_settings (
  id boolean primary key default true check (id),
  enabled boolean not null default false,
  per_run_quota integer not null default 10 check (per_run_quota between 1 and 50),
  last_run_at timestamptz,
  last_status text check (last_status is null or last_status in ('success', 'partial', 'failed', 'skipped')),
  last_error text,
  updated_at timestamptz not null default now()
);
insert into public.catalog_city_sheet_settings (id) values (true) on conflict (id) do nothing;

drop trigger if exists set_catalog_city_sheet_settings_updated_at on public.catalog_city_sheet_settings;
create trigger set_catalog_city_sheet_settings_updated_at
before update on public.catalog_city_sheet_settings
for each row execute function public.set_catalog_updated_at();

-- 4. Journal des passages.
alter table public.catalog_sync_runs drop constraint if exists catalog_sync_runs_run_kind_check;
alter table public.catalog_sync_runs
  add constraint catalog_sync_runs_run_kind_check
  check (run_kind in ('catalog', 'open-sources', 'city-sheets'));

-- 5. Droits : écriture par le serveur (service_role) ; lecture publique des
-- seules fiches publiées ; l'administrateur voit tout et règle l'activation.
alter table public.catalog_city_sheets enable row level security;
alter table public.catalog_city_sheet_settings enable row level security;
revoke all on public.catalog_city_sheets, public.catalog_city_sheet_settings from anon, authenticated;
grant all on public.catalog_city_sheets, public.catalog_city_sheet_settings to service_role;
grant select on public.catalog_city_sheets to anon, authenticated;
grant select, update on public.catalog_city_sheet_settings to authenticated;
grant update (admin_hidden) on public.catalog_city_sheets to authenticated;

drop policy if exists "public reads published city sheets" on public.catalog_city_sheets;
create policy "public reads published city sheets"
  on public.catalog_city_sheets for select to anon, authenticated
  using (published = true and admin_hidden = false);

drop policy if exists "admins read city sheets" on public.catalog_city_sheets;
create policy "admins read city sheets"
  on public.catalog_city_sheets for select to authenticated
  using (private.is_admin(auth.uid()));

drop policy if exists "admins hide city sheets" on public.catalog_city_sheets;
create policy "admins hide city sheets"
  on public.catalog_city_sheets for update to authenticated
  using (private.is_admin(auth.uid()))
  with check (private.is_admin(auth.uid()));

drop policy if exists "admins read city sheet settings" on public.catalog_city_sheet_settings;
create policy "admins read city sheet settings"
  on public.catalog_city_sheet_settings for select to authenticated
  using (private.is_admin(auth.uid()));

drop policy if exists "admins update city sheet settings" on public.catalog_city_sheet_settings;
create policy "admins update city sheet settings"
  on public.catalog_city_sheet_settings for update to authenticated
  using (private.is_admin(auth.uid()))
  with check (private.is_admin(auth.uid()));

-- 6. Empreinte des données de chaque zone : contenu des guides, des faits et
-- des lieux publiés (pas les dates de relevé). Une fiche n'est régénérée que
-- si cette empreinte change.
create or replace function public.catalog_city_sheet_sources()
returns table (
  area_id uuid,
  city text,
  country text,
  country_code text,
  signature text,
  sheets jsonb
)
language sql
stable
security definer
set search_path = public, pg_catalog
as $$
  select a.id, a.city, a.country, a.country_code,
    md5(concat_ws('|',
      a.city, a.country,
      (select md5(concat_ws('#', f.wikidata_id, f.label, f.population, f.currency, f.currency_code,
                            array_to_string(f.languages, ','), array_to_string(f.timezones, ','),
                            f.official_website, f.source_url, f.license))
       from public.catalog_area_facts f
       where f.area_id = a.id and (f.valid_until is null or f.valid_until > now())),
      (select md5(string_agg(concat_ws('#', g.lang, g.section, g.revision_id, md5(g.body), g.source_url),
                             ',' order by g.lang, g.section))
       from public.catalog_area_guides g
       where g.area_id = a.id and (g.valid_until is null or g.valid_until > now())),
      (select md5(string_agg(concat_ws('#', e.id, e.kind, e.provider, e.slug, e.title, md5(coalesce(e.description, '')),
                                       e.price_text, e.tags ->> 'catalog_image_storage_path',
                                       e.tags ->> 'catalog_image_license', e.tags ->> 'cuisine'),
                             ',' order by e.id))
       from public.external_catalog_items e
       where e.area_id = a.id and e.published = true and e.admin_hidden = false
         and e.kind in ('activity', 'restaurant', 'hotel')
         and (e.valid_until is null or e.valid_until > now()))
    )),
    (select jsonb_object_agg(s.lang, jsonb_build_object(
        'signature', s.source_signature, 'version', s.generator_version,
        'hash', s.content_hash, 'generated_at', s.generated_at))
     from public.catalog_city_sheets s where s.area_id = a.id)
  from public.catalog_search_areas a
  where a.enabled = true
  order by a.priority, a.city;
$$;
revoke all on function public.catalog_city_sheet_sources() from public, anon, authenticated;
grant execute on function public.catalog_city_sheet_sources() to service_role;

-- 7. Données d'une zone pour le générateur (bornées pour le Raspberry).
create or replace function public.catalog_city_sheet_inputs(p_area_id uuid)
returns jsonb
language sql
stable
security definer
set search_path = public, pg_catalog
as $$
  with area as (
    select a.id, a.city, a.country, a.country_code
    from public.catalog_search_areas a
    where a.id = p_area_id
  ),
  items as (
    select e.*,
      row_number() over (
        partition by e.kind
        order by (e.tags ->> 'catalog_image_status' = 'cached') desc nulls last,
                 (e.provider = 'wikivoyage') desc,
                 (char_length(coalesce(e.description, '')) >= 40) desc,
                 e.title
      ) as rank_in_kind,
      row_number() over (
        partition by (e.provider = 'wikivoyage' and coalesce(e.price_text, '') <> '')
        order by e.kind, e.title
      ) as rank_priced
    from public.external_catalog_items e
    where e.area_id = p_area_id and e.published = true and e.admin_hidden = false
      and e.kind in ('activity', 'restaurant', 'hotel')
      and e.provider in ('openstreetmap', 'wikivoyage', 'datatourisme')
      and (e.valid_until is null or e.valid_until > now())
  )
  select jsonb_build_object(
    'area', to_jsonb(area),
    'facts', (
      select to_jsonb(f) - 'area_id'
      from public.catalog_area_facts f
      where f.area_id = area.id and (f.valid_until is null or f.valid_until > now())
    ),
    'guides', coalesce((
      select jsonb_agg(to_jsonb(g) - 'area_id' order by g.lang, g.section)
      from public.catalog_area_guides g
      where g.area_id = area.id and (g.valid_until is null or g.valid_until > now())
    ), '[]'::jsonb),
    'items', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', i.id, 'slug', i.slug, 'kind', i.kind, 'title', i.title,
        'description', left(i.description, 900), 'category', i.category,
        'provider', i.provider, 'source_url', i.source_url, 'price_text', i.price_text,
        'image_url', i.image_url, 'fetched_at', i.fetched_at,
        'tags', (select coalesce(jsonb_object_agg(t.key, t.value), '{}'::jsonb)
                 from jsonb_each(i.tags) t
                 where t.key like 'catalog\_image\_%' or t.key like 'wikivoyage\_%'
                    or t.key in ('license', 'license_url', 'wikidata', 'wikimedia_commons',
                                 'cuisine', 'wheelchair', 'datatourisme_publisher'))
      ) order by i.kind, i.rank_in_kind)
      from items i
      where i.rank_in_kind <= 60
         or (i.provider = 'wikivoyage' and coalesce(i.price_text, '') <> '' and i.rank_priced <= 40)
    ), '[]'::jsonb)
  )
  from area;
$$;
revoke all on function public.catalog_city_sheet_inputs(uuid) from public, anon, authenticated;
grant execute on function public.catalog_city_sheet_inputs(uuid) to service_role;

-- 8. Lecture publique d'une fiche publiée, par nom de ville ou par slug ; la
-- langue demandée d'abord, l'autre sinon.
create or replace function public.get_city_sheet(p_city text, p_lang text default 'fr')
returns jsonb
language sql
stable
security definer
set search_path = public, pg_catalog
as $$
  select jsonb_build_object(
    'slug', s.slug, 'lang', s.lang, 'city', s.city, 'country', s.country,
    'content', s.content, 'sections', to_jsonb(s.sections),
    'generated_at', s.generated_at, 'data_updated_on', s.data_updated_on, 'license', s.license
  )
  from public.catalog_city_sheets s
  join public.catalog_search_areas a on a.id = s.area_id and a.enabled = true
  where s.published = true and s.admin_hidden = false
    and (s.slug = lower(left(p_city, 120)) or public.gl_norm(s.city) = public.gl_norm(left(p_city, 100)))
  order by (s.lang = p_lang) desc, (s.slug = lower(left(p_city, 120))) desc, a.priority
  limit 1;
$$;
revoke all on function public.get_city_sheet(text, text) from public;
grant execute on function public.get_city_sheet(text, text) to anon, authenticated, service_role;

-- 9. Planification quotidienne à 05:55, décalée des autres tâches (04:15
-- catalogue, 04:45 photos, 05:25 sources ouvertes, photos de 06:45, 13:45 et
-- 20:45). Le passage ne fait rien tant que l'administrateur n'a pas activé
-- les fiches villes. Réutilise les secrets du Vault du catalogue.
create or replace function public.configure_catalog_city_sheets_cron(p_schedule text default '55 5 * * *')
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
  if p_schedule <> '55 5 * * *' then
    raise exception 'only the fixed daily schedule is allowed';
  end if;
  if not exists (select 1 from vault.decrypted_secrets where name = 'globelink_catalog_sync_secret') then
    raise exception 'configure catalog cron first';
  end if;
  select jobid into v_job_id from cron.job where jobname = 'globelink-daily-city-sheets' limit 1;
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
      body := jsonb_build_object('mode', 'city-sheets', 'triggerSource', 'cron'),
      timeout_milliseconds := 120000
    ) as request_id;
  $command$;
  select cron.schedule('globelink-daily-city-sheets', p_schedule, v_command) into v_job_id;
  return v_job_id;
end;
$$;
revoke all on function public.configure_catalog_city_sheets_cron(text) from public, anon, authenticated;
grant execute on function public.configure_catalog_city_sheets_cron(text) to service_role;
