-- Test de fumée du moteur de recherche « zéro coût ».
-- S'exécute dans une transaction ANNULÉE : aucune donnée n'est conservée.
-- Usage (Raspberry) :
--   docker exec -i <conteneur-db> psql -U postgres -d postgres -v ON_ERROR_STOP=1 \
--     < supabase/tests/zero_cost_search_smoke.sql
begin;

insert into public.external_catalog_items
  (provider, external_id, kind, slug, title, description, category, city, country,
   latitude, longitude, source_url, opening_hours, tags, fetched_at)
values
  ('test-zero-cost', 'r1', 'restaurant', 'zc-test-tasca', 'Tasca do Chico',
   'Petite tasca familiale, cuisine portugaise et fado.', 'restaurant', 'Lisbonne', 'Portugal',
   38.7105, -9.1427, 'https://www.openstreetmap.org/node/1', 'Mo-Su 12:00-23:00',
   '{"amenity":"restaurant","cuisine":"portuguese"}', now()),
  ('test-zero-cost', 'r2', 'restaurant', 'zc-test-snack', 'Snack Bica',
   'Sandwichs et pastéis de nata à petit prix.', 'restaurant', 'Lisbonne', 'Portugal',
   38.7120, -9.1460, 'https://www.openstreetmap.org/node/2', null,
   '{"amenity":"fast_food"}', now()),
  ('test-zero-cost', 'r3', 'restaurant', 'zc-test-gastro', 'Belcanto',
   'Restaurant gastronomique étoilé.', 'restaurant', 'Lisbonne', 'Portugal',
   38.7101, -9.1418, 'https://www.openstreetmap.org/node/3', null,
   '{"amenity":"restaurant","budget_level":"3"}', now()),
  ('test-zero-cost', 'a1', 'activity', 'zc-test-museu', 'Museu Nacional do Azulejo',
   'Musée consacré aux carreaux de faïence portugais.', 'musee', 'Lisbonne', 'Portugal',
   38.7247, -9.1135, 'https://www.openstreetmap.org/node/4', 'Tu-Su 10:00-18:00',
   '{"tourism":"museum","wheelchair":"yes","wikidata":"Q1"}', now()),
  ('test-zero-cost', 'a2', 'activity', 'zc-test-parc', 'Jardim da Estrela',
   'Grand jardin public.', 'activite', 'Lisbonne', 'Portugal',
   38.7139, -9.1597, 'https://www.openstreetmap.org/node/5', null,
   '{"leisure":"park","fee":"no"}', now()),
  ('test-zero-cost', 'x1', 'restaurant', 'zc-test-paris', 'Chez Paris',
   'Bistrot parisien.', 'restaurant', 'Paris', 'France',
   48.8566, 2.3522, 'https://www.openstreetmap.org/node/6', null,
   '{"amenity":"restaurant"}', now()),
  ('test-zero-cost', 'h1', 'restaurant', 'zc-test-hidden', 'Tasca Masquée',
   'Fiche masquée par un admin.', 'restaurant', 'Lisbonne', 'Portugal',
   38.711, -9.143, 'https://www.openstreetmap.org/node/7', null, '{}', now());
update public.external_catalog_items set admin_hidden = true
 where provider = 'test-zero-cost' and external_id = 'h1';

do $$
declare
  v_count integer;
  v_first text;
begin
  -- 1. Catégorie + ville sans mot-clé : 3 restaurants visibles à Lisbonne.
  select count(*) into v_count from public.search_catalog(
    p_city => 'lisbonne', p_kinds => array['restaurant']) where provider = 'test-zero-cost';
  if v_count <> 3 then raise exception 'restaurants Lisbonne attendus 3, obtenus %', v_count; end if;

  -- 2. Budget « pas cher » : le restaurant gastronomique (niveau 3) est exclu.
  select count(*) into v_count from public.search_catalog(
    p_city => 'Lisbonne', p_kinds => array['restaurant'], p_budget_max => 1::smallint)
    where provider = 'test-zero-cost' and title = 'Belcanto';
  if v_count <> 0 then raise exception 'le budget élevé aurait dû être exclu'; end if;

  -- 3. Plein texte sans accent et en français : « musee » trouve le musée.
  select title into v_first from public.search_catalog(p_query => 'musee azulejo', p_city => 'Lisbonne')
    where provider = 'test-zero-cost' limit 1;
  if v_first is distinct from 'Museu Nacional do Azulejo' then
    raise exception 'recherche plein texte : %', v_first; end if;

  -- 4. Faute de frappe (trigrammes) : « tasca do chicco ».
  select title into v_first from public.search_catalog(p_query => 'tasca do chicco')
    where provider = 'test-zero-cost' limit 1;
  if v_first is distinct from 'Tasca do Chico' then raise exception 'faute de frappe : %', v_first; end if;

  -- 5. Thème culture + accessibilité.
  select count(*) into v_count from public.search_catalog(
    p_city => 'Lisbonne', p_themes => array['culture'], p_wheelchair => true)
    where provider = 'test-zero-cost';
  if v_count <> 1 then raise exception 'culture accessible attendue 1, obtenue %', v_count; end if;

  -- 6. Distance : rayon de 1 km autour de la Baixa, sans nom de ville.
  select count(*) into v_count from public.search_catalog(
    p_latitude => 38.7110, p_longitude => -9.1430, p_radius_km => 1) where provider = 'test-zero-cost';
  if v_count <> 3 then raise exception 'rayon 1 km attendu 3, obtenu %', v_count; end if;

  -- 7. Fiche masquée jamais renvoyée.
  select count(*) into v_count from public.search_catalog(p_query => 'masquee')
    where provider = 'test-zero-cost';
  if v_count <> 0 then raise exception 'fiche masquée renvoyée'; end if;

  raise notice 'zero_cost_search_smoke : OK';
end $$;

rollback;
