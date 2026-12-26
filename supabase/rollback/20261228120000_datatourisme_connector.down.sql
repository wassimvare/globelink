-- Annulation de 20261228120000_datatourisme_connector.sql.
-- Rétablit la file photos de 20261227120000, retire les fonctions de la clé
-- et le réglage de la source « datatourisme » (simple configuration).
-- Les fiches DATAtourisme déjà importées restent en base mais sont masquées
-- (published = false) ; les photos stockées et leurs crédits sont conservés.
-- La clé reste dans le coffre ; pour la retirer aussi :
--   delete from vault.secrets where name = 'globelink_datatourisme_api_key';

update public.external_catalog_items set published = false
where provider = 'datatourisme' and published = true;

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

drop function if exists public.set_datatourisme_api_key(text);
drop function if exists public.datatourisme_api_key_configured();
drop function if exists public.get_datatourisme_api_key();

delete from public.catalog_source_settings where source = 'datatourisme';
alter table public.catalog_source_settings
  drop constraint if exists catalog_source_settings_source_check;
alter table public.catalog_source_settings
  add constraint catalog_source_settings_source_check
  check (source in ('openstreetmap', 'wikivoyage', 'wikidata', 'met_norway', 'tourism_rss'));
