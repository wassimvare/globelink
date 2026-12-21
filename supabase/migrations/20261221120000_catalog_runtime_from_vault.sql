-- Configuration du catalogue auto-hébergé lue depuis le coffre (Vault).
--
-- Certaines versions d'Edge Runtime n'embarquent dans chaque fonction que le
-- code importé : le fichier _shared/catalog-runtime.json écrit par le script
-- d'installation y est alors illisible, le secret de synchronisation est vide
-- et chaque appel (cron compris) est refusé en HTTP 401. Les fonctions lisent
-- désormais le secret et l'adresse publique ici, avec la clé service_role.
--
-- Idempotente. Aucune donnée existante n'est modifiée.
-- Rollback : supabase/rollback/20261221120000_catalog_runtime_from_vault.down.sql

create or replace function public.catalog_runtime_config()
returns jsonb
language sql
stable
security definer
set search_path = vault, pg_catalog
as $$
  select jsonb_build_object(
    'syncSecret',
    (select decrypted_secret from vault.decrypted_secrets where name = 'globelink_catalog_sync_secret' limit 1),
    'publicUrl',
    (select decrypted_secret from vault.decrypted_secrets where name = 'globelink_catalog_public_url' limit 1)
  );
$$;
revoke all on function public.catalog_runtime_config() from public, anon, authenticated;
grant execute on function public.catalog_runtime_config() to service_role;

-- Adresse publique HTTPS (tunnel) utilisée pour les URL des photos stockées.
create or replace function public.set_catalog_public_url(p_url text)
returns void
language plpgsql
security definer
set search_path = vault, pg_catalog
as $$
declare
  v_id uuid;
begin
  if current_user not in ('postgres', 'service_role', 'supabase_admin') then
    raise exception 'service role required';
  end if;
  if p_url is null or p_url !~ '^https://[a-zA-Z0-9][a-zA-Z0-9.-]*(:[0-9]{1,5})?$' then
    raise exception 'public HTTPS origin required';
  end if;
  select id into v_id from vault.decrypted_secrets where name = 'globelink_catalog_public_url' limit 1;
  if v_id is null then
    perform vault.create_secret(p_url, 'globelink_catalog_public_url', 'GlobeLink catalog public HTTPS origin');
  else
    perform vault.update_secret(v_id, p_url, 'globelink_catalog_public_url', 'GlobeLink catalog public HTTPS origin');
  end if;
end;
$$;
revoke all on function public.set_catalog_public_url(text) from public, anon, authenticated;
grant execute on function public.set_catalog_public_url(text) to service_role;
