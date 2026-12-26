-- Rollback de 20261216120000_zero_cost_search_engine.sql.
-- Ne supprime aucune donnée : uniquement les index et fonctions ajoutés.
-- Les extensions unaccent et pg_trgm sont conservées (elles peuvent servir
-- ailleurs) ; les retirer manuellement seulement après vérification.
begin;
drop function if exists public.search_catalog(text, text, text, text[], text[], double precision, double precision, double precision, smallint, boolean, integer, integer);
drop index if exists public.external_catalog_items_search_document_idx;
drop index if exists public.external_catalog_items_title_trgm_idx;
drop index if exists public.external_catalog_items_city_norm_idx;
drop index if exists public.external_catalog_items_lat_lng_idx;
drop function if exists public.gl_catalog_quality(text, text, text, jsonb);
drop function if exists public.gl_catalog_budget_level(text, numeric, text, jsonb);
drop function if exists public.gl_catalog_themes(text, text, jsonb);
drop function if exists public.gl_catalog_document(text, text, text, text, text, jsonb);
drop function if exists public.gl_norm(text);
commit;
