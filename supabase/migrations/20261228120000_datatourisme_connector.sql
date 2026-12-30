-- Connecteur DATAtourisme (France), désactivé par défaut.
--
-- 1. Ajoute la source « datatourisme » aux réglages de Administration >
--    Catalogue web (désactivée, 2 zones par passage, stockage des photos
--    coupé tant que l'administrateur ne l'active pas).
-- 2. Clé de l'API DATAtourisme rangée dans le coffre (Vault) sous le nom
--    « globelink_datatourisme_api_key ». Elle n'est jamais renvoyée au
--    navigateur : l'admin voit seulement « clé configurée : oui / non ».
-- 3. File du cache photos : ajoute les fiches qui portent une photo
--    DATAtourisme aux droits ouverts (y compris les lieux OSM fusionnés).
--
-- Idempotente. Ne supprime aucune donnée.
-- Rollback : supabase/rollback/20261228120000_datatourisme_connector.down.sql

-- 1. Source « datatourisme ».
alter table public.catalog_source_settings
  drop constraint if exists catalog_source_settings_source_check;
alter table public.catalog_source_settings
  add constraint catalog_source_settings_source_check
  check (source in ('openstreetmap', 'wikivoyage', 'wikidata', 'met_norway', 'tourism_rss', 'datatourisme'));

insert into public.catalog_source_settings (source, enabled, per_run_quota, config)
values ('datatourisme', false, 2, '{"license": "Licence Ouverte 2.0", "store_photos": false}'::jsonb)
on conflict (source) do nothing;

-- 2. Clé de l'API dans le coffre.
create or replace function public.get_datatourisme_api_key()
returns text
language sql
stable
security definer
set search_path = public, vault
as $$
  select decrypted_secret from vault.decrypted_secrets
  where name = 'globelink_datatourisme_api_key'
  limit 1;
$$;
revoke all on function public.get_datatourisme_api_key() from public, anon, authenticated;
grant execute on function public.get_datatourisme_api_key() to service_role;

create or replace function public.datatourisme_api_key_configured()
returns boolean
language sql
stable
security definer
set search_path = public, vault
as $$
  select exists (
    select 1 from vault.decrypted_secrets
    where name = 'globelink_datatourisme_api_key' and char_length(coalesce(decrypted_secret, '')) >= 8
  )
  and (private.is_admin(auth.uid()) or current_user in ('postgres', 'service_role', 'supabase_admin'));
$$;
revoke all on function public.datatourisme_api_key_configured() from public, anon;
grant execute on function public.datatourisme_api_key_configured() to authenticated, service_role;

-- Enregistrement de la clé, sur le Raspberry uniquement (voir docs/activites-photos.md).
create or replace function public.set_datatourisme_api_key(p_key text)
returns void
language plpgsql
security definer
set search_path = public, vault
as $$
declare v_id uuid;
begin
  if p_key is null or char_length(trim(p_key)) < 8 or char_length(p_key) > 400 or p_key ~ '\s' then
    raise exception 'clé DATAtourisme invalide';
  end if;
  select id into v_id from vault.decrypted_secrets where name = 'globelink_datatourisme_api_key' limit 1;
  if v_id is null then
    perform vault.create_secret(trim(p_key), 'globelink_datatourisme_api_key', 'Clé API DATAtourisme (GlobeLink)');
  else
    perform vault.update_secret(v_id, trim(p_key), 'globelink_datatourisme_api_key', 'Clé API DATAtourisme (GlobeLink)');
  end if;
end;
$$;
revoke all on function public.set_datatourisme_api_key(text) from public, anon, authenticated;
grant execute on function public.set_datatourisme_api_key(text) to service_role;

-- 3. File du cache photos, avec les photos DATAtourisme.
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
    and (e.valid_until is null or e.valid_until > now())
    and coalesce(e.tags ->> 'catalog_image_storage_path', '') = ''
    and (e.provider = 'openstreetmap' or coalesce(e.image_url, '') = '')
    and (
      coalesce(e.tags ->> 'wikimedia_commons', '') <> ''
      or coalesce(e.tags ->> 'wikidata', '') <> ''
      or coalesce(e.tags ->> 'wikipedia', '') <> ''
      or coalesce(e.tags ->> 'datatourisme_image_url', '') <> ''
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
      when coalesce(e.tags ->> 'datatourisme_image_url', '') <> '' then 0
      when coalesce(e.tags ->> 'wikidata', '') <> '' or coalesce(e.tags ->> 'wikipedia', '') <> '' then 1
      when e.kind = 'activity' then 2
      else 3
    end,
    e.fetched_at desc
  limit least(greatest(coalesce(p_limit, 60), 1), 150);
$$;
revoke all on function public.get_catalog_media_candidates(integer) from public, anon, authenticated;
grant execute on function public.get_catalog_media_candidates(integer) to service_role;
