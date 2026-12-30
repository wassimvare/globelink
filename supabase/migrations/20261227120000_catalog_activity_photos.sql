-- Photos libres pour beaucoup plus de fiches du catalogue (activités d'abord).
--
-- Jusqu'ici, seules les fiches OpenStreetMap portant déjà un tag
-- wikimedia_commons, wikidata ou wikipedia étaient proposées au cache photos
-- (71 photos pour 5 452 lieux). La fonction cache-catalog-media sait désormais
-- retrouver l'élément Wikidata d'un lieu par son nom et ses coordonnées, puis
-- une image libre (P18, catégorie Commons P373, geosearch Commons vérifiée par
-- le nom). Cette migration :
--   1. élargit la file d'attente aux activités géolocalisées sans tag, et aux
--      fiches Wikivoyage et DATAtourisme sans photo ;
--   2. retente au bout de 24 h (au lieu d'1 h) après une erreur temporaire,
--      et toujours au bout de 30 jours après un échec définitif ;
--   3. ajoute trois passages photo quotidiens (06:45, 13:45, 20:45 UTC) en plus
--      de celui de 04:45, chacun limité à 45 s de travail ;
--   4. conserve, lors des resynchronisations, la photo stockée, les marqueurs
--      de tentative (date + motif) et les liens ajoutés par d'autres sources
--      (Wikivoyage, DATAtourisme), pour toutes les sources et pas seulement
--      OpenStreetMap. Sans cela, chaque passage OSM effaçait la date de
--      tentative et la règle « pas de nouvel essai avant 30 jours ».
--
-- Idempotente. Ne modifie aucune fiche ni aucune photo existante.
-- Rollback : supabase/rollback/20261227120000_catalog_activity_photos.down.sql

-- Le type de retour change (nouvelles colonnes) : la fonction est recréée.
drop function if exists public.get_catalog_media_candidates(integer);

create function public.get_catalog_media_candidates(p_limit integer default 60)
returns table (
  id uuid,
  provider text,
  external_id text,
  kind text,
  title text,
  category text,
  latitude double precision,
  longitude double precision,
  tags jsonb,
  image_url text,
  fetched_at timestamptz
)
language sql
security definer
set search_path = public
stable
as $$
  select e.id, e.provider, e.external_id, e.kind, e.title, e.category,
         e.latitude, e.longitude, e.tags, e.image_url, e.fetched_at
  from public.external_catalog_items e
  where e.provider in ('openstreetmap', 'wikivoyage', 'datatourisme')
    and e.kind in ('activity', 'restaurant', 'hotel')
    and e.published = true
    and e.admin_hidden = false
    and coalesce(e.tags ->> 'catalog_image_storage_path', '') = ''
    -- Une fiche qui a déjà sa propre photo libre (DATAtourisme) n'est pas traitée.
    and (e.provider = 'openstreetmap' or coalesce(e.image_url, '') = '')
    and (
      coalesce(e.tags ->> 'wikimedia_commons', '') <> ''
      or coalesce(e.tags ->> 'wikidata', '') <> ''
      or coalesce(e.tags ->> 'wikipedia', '') <> ''
      -- Recherche par nom et coordonnées : activités géolocalisées uniquement.
      or (e.kind = 'activity' and e.latitude is not null and e.longitude is not null)
    )
    and (
      coalesce(e.tags ->> 'catalog_image_attempted_at', '') = ''
      or nullif(e.tags ->> 'catalog_image_attempted_at', '')::timestamptz < now() -
        case when e.tags ->> 'catalog_image_status' = 'error' then interval '24 hours' else interval '30 days' end
    )
  order by
    case
      when coalesce(e.tags ->> 'wikimedia_commons', '') <> '' then 0
      when coalesce(e.tags ->> 'wikidata', '') <> '' or coalesce(e.tags ->> 'wikipedia', '') <> '' then 1
      when e.kind = 'activity' then 2
      else 3
    end,
    e.fetched_at desc
  limit least(greatest(coalesce(p_limit, 60), 1), 150);
$$;
revoke all on function public.get_catalog_media_candidates(integer) from public, anon, authenticated;
grant execute on function public.get_catalog_media_candidates(integer) to service_role;

-- Passages photo supplémentaires, avec les mêmes secrets du coffre que celui de 04:45.
create or replace function public.configure_catalog_media_extra_cron(p_schedule text default '45 6,13,20 * * *')
returns bigint language plpgsql security definer
set search_path = public, extensions, vault, cron, net
as $$
declare v_job_id bigint; v_command text;
begin
  if p_schedule <> '45 6,13,20 * * *' then raise exception 'only the fixed schedule is allowed'; end if;
  if not exists (select 1 from vault.decrypted_secrets where name = 'globelink_catalog_sync_secret') then
    raise exception 'configure catalog cron first';
  end if;
  select jobid into v_job_id from cron.job where jobname = 'globelink-catalog-media-extra' limit 1;
  if v_job_id is not null then perform cron.unschedule(v_job_id); end if;
  v_command := $command$
    select net.http_post(
      url := (select decrypted_secret from vault.decrypted_secrets where name = 'globelink_catalog_project_url') || '/functions/v1/cache-catalog-media',
      headers := jsonb_strip_nulls(jsonb_build_object(
        'Content-Type', 'application/json',
        'apikey', (select decrypted_secret from vault.decrypted_secrets where name = 'globelink_catalog_publishable_key'),
        'Authorization', case when (select decrypted_secret from vault.decrypted_secrets where name = 'globelink_catalog_publishable_key') like 'eyJ%' then 'Bearer ' || (select decrypted_secret from vault.decrypted_secrets where name = 'globelink_catalog_publishable_key') else null end,
        'x-catalog-sync-secret', (select decrypted_secret from vault.decrypted_secrets where name = 'globelink_catalog_sync_secret')
      )),
      body := jsonb_build_object('limit', 40, 'triggerSource', 'cron-extra'),
      timeout_milliseconds := 120000
    );
  $command$;
  select cron.schedule('globelink-catalog-media-extra', p_schedule, v_command) into v_job_id;
  return v_job_id;
end;
$$;
revoke all on function public.configure_catalog_media_extra_cron(text) from public, anon, authenticated;
grant execute on function public.configure_catalog_media_extra_cron(text) to service_role;

-- Suivi : fiches avec photo stockée, par source et par méthode (lecture admin).
create or replace function public.catalog_photo_coverage()
returns table (provider text, kind text, total bigint, with_photo bigint, attempted bigint)
language sql
stable
security definer
set search_path = public
as $$
  select e.provider, e.kind, count(*),
         count(*) filter (where coalesce(e.tags ->> 'catalog_image_storage_path', '') <> ''
                             or (e.provider = 'datatourisme' and coalesce(e.image_url, '') <> '')),
         count(*) filter (where coalesce(e.tags ->> 'catalog_image_attempted_at', '') <> '')
  from public.external_catalog_items e
  where e.published = true and e.admin_hidden = false
    and (private.is_admin(auth.uid()) or current_user in ('postgres', 'service_role', 'supabase_admin'))
  group by e.provider, e.kind
  order by e.provider, e.kind;
$$;
revoke all on function public.catalog_photo_coverage() from public, anon;
grant execute on function public.catalog_photo_coverage() to authenticated, service_role;

-- 4. Conservation des tags ajoutés par le cache photos et les fusions.
create or replace function public.preserve_cached_catalog_image()
returns trigger
language plpgsql
security invoker
set search_path = public
as $$
declare
  kept jsonb;
begin
  -- Tags que seule une autre étape écrit : cache photos (catalog_image_*),
  -- fusion DATAtourisme (datatourisme_*), liens Wikivoyage. Une valeur fournie
  -- par la nouvelle version l'emporte toujours.
  select coalesce(jsonb_object_agg(key, value), '{}'::jsonb)
  into kept
  from jsonb_each(coalesce(old.tags, '{}'::jsonb))
  where key like 'catalog\_image\_%'
     or key like 'datatourisme\_%'
     or key in ('wikivoyage_url', 'wikivoyage_id');
  if kept = '{}'::jsonb then
    return new;
  end if;

  if coalesce(old.tags ->> 'catalog_image_storage_path', '') <> ''
     and (new.image_url is null or new.image_url not like '%/storage/v1/object/public/catalog-media/%') then
    new.image_url := old.image_url;
  end if;

  new.tags := kept || coalesce(new.tags, '{}'::jsonb);
  return new;
end;
$$;
