-- GlobeLink « zéro coût » — étape 2 : moteur de recherche plein texte PostgreSQL.
--
-- Remplace l'IA gratuite par une recherche dans le catalogue ouvert
-- (external_catalog_items, y compris les nouvelles sources Wikivoyage/Wikidata).
--
-- Principes :
-- * idempotente : peut être rejouée sans effet de bord ;
-- * aucune ligne existante n'est modifiée : uniquement des fonctions et des
--   index d'expression (pas de colonne ajoutée, pas de réécriture de table) ;
-- * réversible : voir supabase/rollback/20261216120000_zero_cost_search_engine.down.sql ;
-- * sécurité : la fonction de recherche est SECURITY DEFINER (pour utiliser les
--   index sous RLS) et applique elle-même, à l'identique, les conditions de la
--   politique « public reads visible external catalog » (voir plus bas).
-- * annulation : annuler d'abord 20261217120000_zero_cost_open_sources, dont la
--   fonction get_area_guide utilise gl_norm.

create schema if not exists extensions;
create extension if not exists unaccent with schema extensions;
create extension if not exists pg_trgm with schema extensions;

-- Normalisation immuable (minuscules, sans accents) utilisable dans un index.
create or replace function public.gl_norm(p_text text)
returns text
language sql
immutable
parallel safe
set search_path = public, extensions, pg_catalog
as $$
  select lower(unaccent('unaccent'::regdictionary, coalesce(p_text, '')));
$$;

-- Document plein texte multilingue d'une fiche : titre (A), description et
-- mots-clés en français + anglais (B), catégorie et lieu (C).
create or replace function public.gl_catalog_document(
  p_title text,
  p_description text,
  p_category text,
  p_city text,
  p_country text,
  p_tags jsonb
)
returns tsvector
language sql
immutable
parallel safe
set search_path = public, extensions, pg_catalog
as $$
  with parts as (
    select
      public.gl_norm(p_title) as title,
      public.gl_norm(
        coalesce(p_description, '') || ' ' ||
        coalesce(p_tags ->> 'cuisine', '') || ' ' ||
        coalesce(p_tags ->> 'amenity', '') || ' ' ||
        coalesce(p_tags ->> 'tourism', '') || ' ' ||
        coalesce(p_tags ->> 'leisure', '') || ' ' ||
        coalesce(p_tags ->> 'historic', '') || ' ' ||
        coalesce(p_tags ->> 'natural', '') || ' ' ||
        coalesce(p_tags ->> 'wikivoyage_section', '') || ' ' ||
        coalesce(p_tags ->> 'keywords', '')
      ) as body,
      public.gl_norm(
        coalesce(p_category, '') || ' ' || coalesce(p_city, '') || ' ' || coalesce(p_country, '')
      ) as place
  )
  select
    setweight(to_tsvector('simple'::regconfig, title), 'A') ||
    setweight(to_tsvector('french'::regconfig, title || ' ' || body), 'B') ||
    setweight(to_tsvector('english'::regconfig, title || ' ' || body), 'B') ||
    setweight(to_tsvector('simple'::regconfig, place), 'C')
  from parts;
$$;

-- Thèmes de filtrage dérivés des catégories et tags OSM/Wikivoyage.
create or replace function public.gl_catalog_themes(p_kind text, p_category text, p_tags jsonb)
returns text[]
language sql
immutable
parallel safe
set search_path = public, pg_catalog
as $$
  select array_remove(array[
    p_kind,
    case when p_kind = 'activity'
      and (
        coalesce(p_category, '') in ('musee', 'event')
        or coalesce(p_tags ->> 'tourism', '') in ('museum', 'gallery', 'artwork')
        or coalesce(p_tags ->> 'amenity', '') in ('theatre', 'arts_centre', 'cinema', 'place_of_worship')
        or coalesce(p_tags ->> 'historic', '') <> ''
        or coalesce(p_tags ->> 'wikivoyage_section', '') = 'see'
      ) then 'culture' end,
    case when p_kind = 'activity'
      and (
        coalesce(p_tags ->> 'leisure', '') in ('park', 'nature_reserve', 'garden', 'beach_resort')
        or coalesce(p_tags ->> 'tourism', '') = 'viewpoint'
        or coalesce(p_tags ->> 'natural', '') <> ''
      ) then 'nature' end,
    case when p_kind = 'activity'
      and (
        coalesce(p_tags ->> 'leisure', '') in ('water_park', 'sports_centre', 'bowling_alley', 'marina', 'horse_riding')
        or coalesce(p_tags ->> 'tourism', '') in ('theme_park', 'zoo', 'aquarium')
        or coalesce(p_tags ->> 'wikivoyage_section', '') = 'do'
      ) then 'loisirs' end
  ], null);
$$;

-- Niveau de budget indicatif (1 = économique, 2 = moyen, 3 = élevé), ou null
-- si rien ne permet de l'estimer. Ce n'est jamais un prix garanti.
create or replace function public.gl_catalog_budget_level(
  p_kind text,
  p_price_amount numeric,
  p_price_text text,
  p_tags jsonb
)
returns smallint
language sql
immutable
parallel safe
set search_path = public, pg_catalog
as $$
  select case
    when p_tags ->> 'budget_level' ~ '^[123]$' then (p_tags ->> 'budget_level')::smallint
    when p_kind = 'restaurant' and coalesce(p_tags ->> 'amenity', '') in ('fast_food', 'food_court', 'cafe') then 1
    when p_kind = 'hotel' and coalesce(p_tags ->> 'tourism', '') in ('hostel', 'camp_site', 'guest_house') then 1
    when p_kind = 'hotel' and coalesce(p_tags ->> 'tourism', '') = 'resort' then 3
    when p_kind = 'hotel' and coalesce(p_tags ->> 'stars', '') ~ '^[0-9]' then
      case when substring(p_tags ->> 'stars' from '^[0-9]')::int <= 2 then 1
           when substring(p_tags ->> 'stars' from '^[0-9]')::int = 3 then 2
           else 3 end
    when p_kind = 'activity' and (coalesce(p_tags ->> 'fee', '') = 'no' or p_price_text ilike 'gratuit%') then 1
    else null
  end::smallint;
$$;

-- Qualité de fiche : photo, horaires, description, lien officiel/Wikidata (0..1).
create or replace function public.gl_catalog_quality(
  p_image_url text,
  p_opening_hours text,
  p_description text,
  p_tags jsonb
)
returns real
language sql
immutable
parallel safe
set search_path = public, pg_catalog
as $$
  select (
    case when coalesce(p_image_url, '') <> '' or coalesce(p_tags ->> 'catalog_image_storage_path', '') <> '' then 0.35 else 0 end
    + case when coalesce(p_opening_hours, '') <> '' then 0.25 else 0 end
    + case when char_length(coalesce(p_description, '')) >= 40 then 0.25 else 0 end
    + case when coalesce(p_tags ->> 'website', '') <> '' or coalesce(p_tags ->> 'wikidata', '') <> '' then 0.15 else 0 end
  )::real;
$$;

-- Index GIN plein texte et trigrammes (fautes de frappe), plus index de lieu.
create index if not exists external_catalog_items_search_document_idx
  on public.external_catalog_items
  using gin (public.gl_catalog_document(title, description, category, city, country, tags));
-- La classe d'opérateurs trigrammes est qualifiée par le schéma réel de
-- pg_trgm (« extensions » sur Supabase, parfois « public » si déjà installée).
do $$
declare v_schema text;
begin
  select n.nspname into v_schema
  from pg_extension x join pg_namespace n on n.oid = x.extnamespace
  where x.extname = 'pg_trgm';
  execute format(
    'create index if not exists external_catalog_items_title_trgm_idx on public.external_catalog_items using gin (public.gl_norm(title) %I.gin_trgm_ops)',
    v_schema
  );
end $$;
create index if not exists external_catalog_items_city_norm_idx
  on public.external_catalog_items (public.gl_norm(city));
create index if not exists external_catalog_items_lat_lng_idx
  on public.external_catalog_items (latitude, longitude);

-- Recherche classée. Les filtres « ouvert maintenant » et l'analyse des
-- horaires sont faits côté serveur applicatif (src/lib/search/opening-hours.ts).
--
-- SECURITY DEFINER : sous RLS, PostgreSQL ne peut pas utiliser les index GIN
-- (opérateurs non « leakproof ») et recalculerait le document de chaque ligne.
-- La fonction applique donc elle-même, à l'identique, la politique
-- « public reads visible external catalog » : published, non masquée, non expirée.
-- Elle ne renvoie que des colonnes déjà lisibles par anon.
drop function if exists public.search_catalog(text, text, text, text[], text[], double precision, double precision, double precision, smallint, boolean, integer, integer);
create or replace function public.search_catalog(
  p_query text default null,
  p_city text default null,
  p_country text default null,
  p_kinds text[] default null,
  p_themes text[] default null,
  p_latitude double precision default null,
  p_longitude double precision default null,
  p_radius_km double precision default 15,
  p_budget_max smallint default null,
  p_wheelchair boolean default false,
  p_limit integer default 30,
  p_offset integer default 0
)
returns table (
  id uuid,
  provider text,
  external_id text,
  kind text,
  slug text,
  title text,
  description text,
  category text,
  city text,
  country text,
  latitude double precision,
  longitude double precision,
  image_url text,
  source_url text,
  booking_url text,
  price_text text,
  opening_hours text,
  tags jsonb,
  fetched_at timestamptz,
  distance_km double precision,
  budget_level smallint,
  quality real,
  text_rank real,
  score real
)
language plpgsql
stable
security definer
set search_path = public, extensions, pg_catalog
as $fn$
declare
  v_query text := nullif(public.gl_norm(trim(coalesce(p_query, ''))), '');
  v_city text := nullif(public.gl_norm(trim(coalesce(p_city, ''))), '');
  v_country text := nullif(public.gl_norm(trim(coalesce(p_country, ''))), '');
  v_radius double precision := greatest(0.5, least(coalesce(p_radius_km, 15), 80));
  v_limit integer := least(greatest(coalesce(p_limit, 30), 1), 100);
  v_offset integer := least(greatest(coalesce(p_offset, 0), 0), 500);
  v_has_point boolean := p_latitude is not null and p_longitude is not null;
  v_lat_delta double precision;
  v_lng_delta double precision;
  v_expr text;
  v_tsq tsquery;
  v_pool integer;
begin
  if char_length(coalesce(p_query, '')) > 300 then
    raise exception 'QUERY_TOO_LONG' using errcode = '22023';
  end if;
  if v_has_point then
    v_lat_delta := v_radius / 111.0;
    v_lng_delta := v_radius / (111.0 * greatest(cos(radians(p_latitude)), 0.05));
  end if;

  select string_agg(quote_literal(token) || ':*', ' | ')
    into v_expr
  from (
    select distinct token
    from regexp_split_to_table(coalesce(v_query, ''), '[^a-z0-9]+') as token
    where char_length(token) >= 2
    limit 12
  ) t;
  if v_expr is not null then
    v_tsq := to_tsquery('simple'::regconfig, v_expr)
      || to_tsquery('french'::regconfig, v_expr)
      || to_tsquery('english'::regconfig, v_expr);
  end if;
  -- Réserve de candidats avant classement fin : borne le coût sur le Pi.
  v_pool := least(600, (v_limit + v_offset) * 8);

  return query
  with candidates as (
    select e.*
    from public.external_catalog_items e
    where e.published = true
      and e.admin_hidden = false
      and (e.valid_until is null or e.valid_until > now())
      and (p_kinds is null or cardinality(p_kinds) = 0 or e.kind = any (p_kinds))
      and (v_country is null or public.gl_norm(e.country) = v_country)
      and (
        (v_city is null and not v_has_point)
        or (v_city is not null and public.gl_norm(e.city) = v_city)
        or (
          v_has_point
          and e.latitude between p_latitude - v_lat_delta and p_latitude + v_lat_delta
          and e.longitude between p_longitude - v_lng_delta and p_longitude + v_lng_delta
        )
      )
      and (
        v_tsq is null
        or public.gl_catalog_document(e.title, e.description, e.category, e.city, e.country, e.tags) @@ v_tsq
        or public.gl_norm(e.title) % v_query
        or public.gl_norm(e.title) %> v_query
      )
    -- Sans mot-clé, la réserve garde d'abord les fiches les plus complètes.
    order by case when v_tsq is null then
      (coalesce(e.image_url, '') <> '' or coalesce(e.tags ->> 'catalog_image_storage_path', '') <> '')::int
      + (coalesce(e.opening_hours, '') <> '')::int
      + (char_length(coalesce(e.description, '')) >= 40)::int
    else 0 end desc,
    e.fetched_at desc
    limit v_pool
  ),
  filtered as (
    select
      c.*,
      case
        when not v_has_point or c.latitude is null or c.longitude is null then null
        else 2 * 6371 * asin(sqrt(
          power(sin(radians(c.latitude - p_latitude) / 2), 2)
          + cos(radians(p_latitude)) * cos(radians(c.latitude))
          * power(sin(radians(c.longitude - p_longitude) / 2), 2)
        ))
      end as dist,
      public.gl_catalog_budget_level(c.kind, c.price_amount, c.price_text, c.tags) as budget,
      public.gl_catalog_quality(c.image_url, c.opening_hours, c.description, c.tags) as qual
    from candidates c
    where (p_themes is null or cardinality(p_themes) = 0
           or public.gl_catalog_themes(c.kind, c.category, c.tags) && p_themes)
      and (not coalesce(p_wheelchair, false) or coalesce(c.tags ->> 'wheelchair', '') in ('yes', 'designated'))
  ),
  scored as (
    select
      f.*,
      case when v_tsq is null then 0 else
        ts_rank_cd(public.gl_catalog_document(f.title, f.description, f.category, f.city, f.country, f.tags), v_tsq, 32)
      end::real as rank_text,
      case when v_query is null then 0 else
        greatest(similarity(public.gl_norm(f.title), v_query), word_similarity(v_query, public.gl_norm(f.title)))
      end::real as rank_trgm,
      exp(-greatest(extract(epoch from (now() - coalesce(f.source_updated_at, f.fetched_at))) / 86400.0, 0) / 90.0)::real as fresh
    from filtered f
    where (f.dist is null or f.dist <= v_radius or (v_city is not null and public.gl_norm(f.city) = v_city))
      and (p_budget_max is null or f.budget is null or f.budget <= p_budget_max)
  )
  select
    s.id, s.provider, s.external_id, s.kind, s.slug, s.title, s.description, s.category,
    s.city, s.country, s.latitude, s.longitude, s.image_url, s.source_url, s.booking_url,
    s.price_text, s.opening_hours, s.tags, s.fetched_at,
    s.dist,
    s.budget,
    s.qual,
    s.rank_text,
    (
      case when v_query is null then
        0.50 * s.qual
        + 0.35 * coalesce(1.0 / (1.0 + s.dist / 2.0), 0.5)
        + 0.15 * s.fresh
      else
        0.50 * least(s.rank_text * 4, 1)
        + 0.20 * s.rank_trgm
        + 0.15 * coalesce(1.0 / (1.0 + s.dist / 2.0), 0.5)
        + 0.10 * s.qual
        + 0.05 * s.fresh
      end
      - case when p_budget_max is not null and s.budget is null then 0.05 else 0 end
    )::real
  from scored s
  order by 24 desc, s.title asc
  limit v_limit
  offset v_offset;
end;
$fn$;

revoke all on function public.search_catalog(text, text, text, text[], text[], double precision, double precision, double precision, smallint, boolean, integer, integer) from public;
grant execute on function public.search_catalog(text, text, text, text[], text[], double precision, double precision, double precision, smallint, boolean, integer, integer) to anon, authenticated, service_role;
grant execute on function public.gl_norm(text) to anon, authenticated, service_role;
grant execute on function public.gl_catalog_document(text, text, text, text, text, jsonb) to anon, authenticated, service_role;
grant execute on function public.gl_catalog_themes(text, text, jsonb) to anon, authenticated, service_role;
grant execute on function public.gl_catalog_budget_level(text, numeric, text, jsonb) to anon, authenticated, service_role;
grant execute on function public.gl_catalog_quality(text, text, text, jsonb) to anon, authenticated, service_role;
