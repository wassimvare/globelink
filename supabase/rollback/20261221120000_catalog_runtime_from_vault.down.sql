-- Rollback de 20261221120000_catalog_runtime_from_vault.sql.
-- Le secret « globelink_catalog_public_url » reste dans le coffre (Vault) ;
-- le supprimer à la main seulement si besoin.
begin;
drop function if exists public.set_catalog_public_url(text);
drop function if exists public.catalog_runtime_config();
commit;
