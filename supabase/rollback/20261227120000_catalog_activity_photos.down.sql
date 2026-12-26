-- Annulation de 20261227120000_catalog_activity_photos.sql.
-- Retire les passages photo supplémentaires et rétablit la file d'attente
-- d'origine (fiches OSM portant un tag Commons, Wikidata ou Wikipédia).
-- Les photos déjà stockées et leurs crédits restent en place.

do $$
declare v_job_id bigint;
begin
  if to_regclass('cron.job') is not null then
    select jobid into v_job_id from cron.job where jobname = 'globelink-catalog-media-extra' limit 1;
    if v_job_id is not null then perform cron.unschedule(v_job_id); end if;
  end if;
end;
$$;

drop function if exists public.configure_catalog_media_extra_cron(text);
drop function if exists public.catalog_photo_coverage();
drop function if exists public.get_catalog_media_candidates(integer);

create function public.get_catalog_media_candidates(p_limit integer default 60)
returns table (
  id uuid,
  external_id text,
  title text,
  tags jsonb,
  image_url text,
  fetched_at timestamptz
)
language sql
security definer
set search_path = public
stable
as $$
  select e.id, e.external_id, e.title, e.tags, e.image_url, e.fetched_at
  from public.external_catalog_items e
  where e.provider = 'openstreetmap'
    and e.kind in ('activity','restaurant','hotel')
    and e.published = true
    and e.admin_hidden = false
    and coalesce(e.tags ->> 'catalog_image_storage_path', '') = ''
    and (
      coalesce(e.tags ->> 'wikimedia_commons', '') <> ''
      or coalesce(e.tags ->> 'wikidata', '') <> ''
      or coalesce(e.tags ->> 'wikipedia', '') <> ''
    )
    and (
      coalesce(e.tags ->> 'catalog_image_attempted_at', '') = ''
      or nullif(e.tags ->> 'catalog_image_attempted_at', '')::timestamptz < now() - case when e.tags ->> 'catalog_image_status' = 'error' then interval '1 hour' else interval '30 days' end
    )
  order by
    case when coalesce(e.tags ->> 'wikimedia_commons', '') <> '' then 0 else 1 end,
    e.fetched_at desc
  limit least(greatest(coalesce(p_limit, 60), 1), 150);
$$;
revoke all on function public.get_catalog_media_candidates(integer) from public, anon, authenticated;
grant execute on function public.get_catalog_media_candidates(integer) to service_role;
