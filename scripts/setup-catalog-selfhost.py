#!/usr/bin/env python3
"""Install and verify GlobeLink's two catalog jobs on an existing Supabase Docker stack.

Run on the Raspberry: sudo python3 scripts/setup-catalog-selfhost.py --public-url https://...
No package installation, Compose rewrite, user-data deletion, or cloud access.
--zero-cost also applies the search engine and open-sources migrations after a
full backup of the public schema (see docs/zero-cost-search.md).
--photos applies the activity photos and DATAtourisme migrations (see
docs/activites-photos.md); --datatourisme-key asks for the API key without echo
and stores it in Vault (never on the command line, in logs or in files).
"""
import argparse
import datetime
import getpass
import json
import os
from pathlib import Path
import re
import secrets
import shutil
import subprocess
import sys
import time
import urllib.error
import urllib.request
from urllib.parse import quote, urlsplit

ROOT = Path(__file__).resolve().parent.parent
NAMES = ("sync-travel-catalog", "cache-catalog-media")
# Fiches villes (docs/fiches-villes.md) : option --city-sheets.
CITY_SHEETS_MIGRATION = "20261229120000_city_sheets.sql"
ZERO_COST_MIGRATIONS = (
    "20261216120000_zero_cost_search_engine.sql",
    "20261217120000_zero_cost_open_sources.sql",
)
# Photos libres pour les activités (Wikidata/Commons) et connecteur DATAtourisme.
PHOTO_MIGRATIONS = (
    "20261227120000_catalog_activity_photos.sql",
    "20261228120000_datatourisme_connector.sql",
)


def run(args, data=None):
    result = subprocess.run(args, input=data, text=True, capture_output=True)
    if result.returncode:
        # Commands may consume credentials on stdin. Never print commands or raw errors.
        raise RuntimeError(f"Échec de {args[0]} {args[1]} ; arrêt sans afficher de secrets.")
    return result.stdout.strip()


def image_repository(reference):
    """« ghcr.io/supabase/postgres:15.8@sha256:… » -> « ghcr.io/supabase/postgres »."""
    name = reference.split("@", 1)[0]
    last = name.rsplit("/", 1)[-1]
    if ":" in last:
        name = name[: len(name) - len(last)] + last.split(":", 1)[0]
    return name


def image_matches(reference, image):
    # Correspondance exacte du dépôt : « supabase/postgres » ne doit pas
    # attraper « supabase/postgres-meta ».
    repository = image_repository(reference)
    return repository == image or repository.endswith("/" + image)


def select_container(containers, image, explicit):
    matches = [
        c
        for c in containers
        if (c["Name"].lstrip("/") == explicit if explicit else image_matches(c["Config"]["Image"], image))
    ]
    if len(matches) != 1:
        names = ", ".join(c["Name"].lstrip("/") for c in matches) or "aucun"
        raise RuntimeError(f"Conteneur {image} non unique : {names}. Préciser --db-container ou --functions-container.")
    return matches[0]


def env(container):
    return dict(value.split("=", 1) for value in container["Config"]["Env"] if "=" in value)


def sql_literal(value):
    return "'" + value.replace("'", "''") + "'"


def public_origin(value):
    parsed = urlsplit(value)
    if parsed.scheme != "https" or not parsed.hostname or parsed.username or parsed.password or parsed.path not in ("", "/") or parsed.query or parsed.fragment:
        raise argparse.ArgumentTypeError("Fournir l'origine HTTPS publique du Raspberry, sans chemin ni identifiants.")
    return value.rstrip("/")


def _masked_body(error, headers):
    try:
        text = error.read(300).decode(errors="replace")
    except Exception:  # noqa: BLE001 - message d'erreur seulement
        return ""
    for value in headers.values():
        if value and len(value) >= 8:
            text = text.replace(value, "«masqué»")
    return text.strip()


def request(url, headers, body, wait_seconds=0):
    """POST JSON. Avec wait_seconds, patiente tant que la passerelle répond
    502/503/504 ou que le service est injoignable (redémarrage en cours)."""
    deadline = time.monotonic() + wait_seconds
    while True:
        req = urllib.request.Request(url, data=json.dumps(body).encode(), headers=headers, method="POST")
        try:
            with urllib.request.urlopen(req, timeout=150) as response:
                return json.load(response)
        except urllib.error.HTTPError as error:
            detail = _masked_body(error, headers)
            if error.code in (502, 503, 504) and time.monotonic() < deadline:
                time.sleep(5)
                continue
            message = f"Fonction inaccessible : HTTP {error.code}"
            if detail:
                message += f" ({detail})"
            raise RuntimeError(message + ". Vérifier le routage et les journaux Edge Functions dans Coolify.") from None
        except (urllib.error.URLError, TimeoutError, ConnectionError):
            if time.monotonic() < deadline:
                time.sleep(5)
                continue
            raise RuntimeError("Fonction injoignable ou délai dépassé ; vérifier le tunnel et les journaux Coolify.") from None


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--public-url", required=True, type=public_origin)
    parser.add_argument("--city-sheets", action="store_true", help="Installer et activer les fiches villes (implique --zero-cost ; sauvegarde complète avant)")
    parser.add_argument("--db-container")
    parser.add_argument("--functions-container")
    parser.add_argument("--check-only", action="store_true", help="Inspection locale, aucune modification")
    parser.add_argument("--zero-cost", action="store_true", help="Appliquer aussi la recherche GlobeLink et les sources ouvertes (sauvegarde complète avant)")
    parser.add_argument("--photos", action="store_true", help="Appliquer aussi les photos d'activités et DATAtourisme (sauvegarde complète avant)")
    parser.add_argument("--datatourisme-key", action="store_true", help="Demander la clé API DATAtourisme (saisie masquée) et la ranger dans le coffre")
    args = parser.parse_args()
    if args.city_sheets:
        args.zero_cost = True  # Les fiches lisent les guides et faits des sources ouvertes.
    if os.geteuid() != 0:
        raise RuntimeError("Relancer avec sudo pour accéder aux volumes Docker.")
    ids = run(["docker", "ps", "-q"]).split()
    if not ids:
        raise RuntimeError("Aucun conteneur Docker actif.")
    containers = json.loads(run(["docker", "inspect", *ids]))
    db = select_container(containers, "supabase/postgres", args.db_container)
    edge = select_container(containers, "supabase/edge-runtime", args.functions_container)
    if not set(db["NetworkSettings"]["Networks"]) & set(edge["NetworkSettings"]["Networks"]):
        raise RuntimeError("La base et les fonctions n'appartiennent pas au même réseau Docker.")
    mounts = [m for m in edge["Mounts"] if m["Destination"].rstrip("/") in ("/home/deno/functions", "/app/edge-functions")]
    if len(mounts) != 1:
        raise RuntimeError("Volume persistant des fonctions introuvable ; vérifier le montage dans Coolify.")
    target = Path(mounts[0]["Source"])
    if not (target / "main" / "index.ts").exists():
        raise RuntimeError("Point d'entrée main/index.ts absent ; installation non reconnue.")
    settings = env(edge)
    key = settings.get("SUPABASE_ANON_KEY") or settings.get("SUPABASE_PUBLISHABLE_KEY")
    if not key:
        key = json.loads(settings.get("SUPABASE_PUBLISHABLE_KEYS", "{}" )).get("default")
    internal = settings.get("SUPABASE_URL", "").rstrip("/")
    if not key or not re.fullmatch(r"https?://[a-zA-Z0-9][a-zA-Z0-9.-]*(?::[0-9]{1,5})?", internal):
        raise RuntimeError("SUPABASE_URL ou clé publique absente des fonctions.")
    db_name = env(db).get("POSTGRES_DB", "postgres")
    def sql(statement):
        return run(["docker", "exec", "-i", "-u", "postgres", db["Id"], "psql", "-X", "-v", "ON_ERROR_STOP=1", "-U", "postgres", "-d", db_name, "-At"], statement)
    check = sql("select to_regclass('public.external_catalog_items') is not null and to_regclass('public.catalog_sync_runs') is not null;")
    if check != "t":
        raise RuntimeError("Tables du catalogue absentes : terminer d'abord la migration de GlobeLink.")
    print(f"Base : {db['Name'].lstrip('/')} ; fonctions : {edge['Name'].lstrip('/')}", flush=True)
    print("Catalogue existant et volume persistant détectés.", flush=True)
    # Les anciennes migrations photo sont réappliquées à chaque passage. Une fois
    # les photos d'activités installées, il faut réappliquer aussi les nouvelles,
    # sinon la file de photos reviendrait à l'ancienne version (ou échouerait).
    if not args.photos and sql("select to_regprocedure('public.catalog_photo_coverage()') is not null;") == "t":
        args.photos = True
        print("Photos d'activités déjà installées : leurs migrations seront réappliquées.", flush=True)
    if args.check_only:
        print("Inspection terminée, aucune modification.")
        return

    backup = Path("/var/backups/globelink-catalog") / datetime.datetime.now(datetime.timezone.utc).strftime("%Y%m%d-%H%M%S")
    backup.mkdir(parents=True, mode=0o700)
    # Preserve the exact deployed functions before replacing only the two jobs.
    for name in (*NAMES, "_shared"):
        if (target / name).exists():
            shutil.copytree(target / name, backup / name)
    schema = run(["docker", "exec", "-u", "postgres", db["Id"], "pg_dump", "-U", "postgres", "-d", db_name, "--schema-only", "--schema=public"])
    (backup / "public-schema.sql").write_text(schema)
    if args.zero_cost or args.photos:
        # Sauvegarde complète (schéma + données) du schéma public avant les nouvelles migrations.
        dump = "/tmp/globelink-before-zero-cost.dump"
        run(["docker", "exec", "-u", "postgres", db["Id"], "pg_dump", "-U", "postgres", "-d", db_name, "-Fc", "--schema=public", "-f", dump])
        run(["docker", "cp", f"{db['Id']}:{dump}", str(backup / "public-full.dump")])
        run(["docker", "exec", "-u", "postgres", db["Id"], "rm", "-f", dump])
        (backup / "public-full.dump").chmod(0o600)
        print(f"Sauvegarde complète du schéma public : {backup / 'public-full.dump'}", flush=True)
    config_path = target / "_shared" / "catalog-runtime.json"
    previous = json.loads(config_path.read_text()) if config_path.exists() else {}
    secret = settings.get("CATALOG_SYNC_SECRET") or previous.get("syncSecret") or secrets.token_urlsafe(40)
    if len(secret) < 24:
        raise RuntimeError("CATALOG_SYNC_SECRET existant trop court ; le corriger dans Coolify.")
    for name in NAMES:
        shutil.copytree(
            ROOT / "supabase/functions" / name,
            target / name,
            dirs_exist_ok=True,
            ignore=shutil.ignore_patterns("*.test.ts", "testing"),
        )
    (target / "_shared").mkdir(exist_ok=True)
    shutil.copy2(ROOT / "supabase/functions/_shared/catalog-runtime.ts", target / "_shared/catalog-runtime.ts")
    # The worker shares the service-role environment already; keep runtime config out of Git.
    config_path.write_text(json.dumps({"syncSecret": secret, "publicUrl": args.public_url}))
    config_path.chmod(0o640)

    sql("create extension if not exists pg_cron with schema pg_catalog; create extension if not exists pg_net with schema extensions; create extension if not exists supabase_vault with schema vault;")
    migrations = ROOT / "supabase/migrations"
    statements = ""
    if args.photos:
        # La file de photos d'activités a d'autres colonnes que l'ancienne : la
        # retirer d'abord (dans la même transaction) pour que les anciennes
        # migrations puissent la recréer, avant que les nouvelles la remplacent.
        statements += "drop function if exists public.get_catalog_media_candidates(integer);\n"
    statements += (migrations / "20260905081916_catalog_local_first_media_cache.sql").read_text()
    statements += "\n" + (migrations / "20260922164514_catalog_self_hosted_runtime.sql").read_text()
    # Secret et adresse publique lisibles depuis le coffre : certaines versions
    # d'Edge Runtime n'embarquent pas catalog-runtime.json avec les fonctions.
    statements += "\n" + (migrations / "20261221120000_catalog_runtime_from_vault.sql").read_text()
    statements += "\n" + (migrations / "20261226120000_catalog_media_retry_blocked_host.sql").read_text()
    statements += "\nselect public.configure_catalog_daily_cron(" + ",".join(map(sql_literal, [internal, key, secret])) + ");"
    statements += "\nselect public.configure_catalog_media_daily_cron();"
    statements += "\nselect public.set_catalog_public_url(" + sql_literal(args.public_url) + ");"
    if args.zero_cost:
        for name in ZERO_COST_MIGRATIONS:
            statements += "\n" + (migrations / name).read_text()
        statements += "\nselect public.configure_catalog_open_sources_cron('25 5 * * *');"
    if args.photos:
        for name in PHOTO_MIGRATIONS:
            statements += "\n" + (migrations / name).read_text()
        statements += "\nselect public.configure_catalog_media_extra_cron('45 6,13,20 * * *');"
    statements += "\nnotify pgrst, 'reload schema';"
    if args.city_sheets:
        statements += "\n" + (migrations / CITY_SHEETS_MIGRATION).read_text()
        # Programme gratuit « X en N jours » : 3 par jour et par utilisateur.
        statements += "\n" + (migrations / "20261230120000_free_search_plan_quota.sql").read_text()
        statements += "\nselect public.configure_catalog_city_sheets_cron('55 5 * * *');"
        statements += "\nupdate public.catalog_city_sheet_settings set enabled = true where id;"
    if args.photos:
        # DATAtourisme dans son propre passage (budget 35 s, deux fois par jour).
        # Après les fiches villes, qui redéfinissent la même contrainte run_kind.
        statements += "\n" + (migrations / "20261231120000_datatourisme_own_run.sql").read_text()
        statements += "\nselect public.configure_catalog_datatourisme_cron('40 5,17 * * *');"
    sql("begin;\n" + statements + "\ncommit;")
    if args.datatourisme_key:
        # Saisie masquée ; la clé passe par l'entrée standard de psql, jamais en argument.
        api_key = getpass.getpass("Clé API DATAtourisme (rien ne s'affiche) : ").strip()
        if not re.fullmatch(r"[A-Za-z0-9._~+/=-]{8,400}", api_key):
            raise RuntimeError("Clé DATAtourisme vide ou invalide ; rien n'a été enregistré.")
        sql("select public.set_datatourisme_api_key(" + sql_literal(api_key) + ");")
        del api_key
        print("Clé DATAtourisme rangée dans le coffre (globelink_datatourisme_api_key).", flush=True)
    run(["docker", "restart", edge["Id"]])
    print(f"Fonctions installées ; sauvegarde : {backup}", flush=True)
    headers = {"Content-Type": "application/json", "apikey": key, "x-catalog-sync-secret": secret}
    if key.startswith("eyJ"):
        headers["Authorization"] = "Bearer " + key
    # A small photo batch verifies the actual worker/database/storage path before the long sync.
    # Sur un Raspberry Pi, le redémarrage d'Edge Runtime peut prendre plus d'une minute.
    print("Attente du redémarrage des fonctions (jusqu'à 2 minutes)…", flush=True)
    time.sleep(5)
    photo = request(args.public_url + "/functions/v1/cache-catalog-media", headers, {"limit": 5}, wait_seconds=120)
    print("Premier lot photos : " + json.dumps({k: photo.get(k) for k in ("processed", "cached", "skipped", "failed", "rateLimited")}), flush=True)
    print("Remplissage du catalogue en cours…", flush=True)
    sync = request(args.public_url + "/functions/v1/sync-travel-catalog", headers, {"triggerSource": "self-hosted-setup"})
    if sync.get("ok") is not True:
        raise RuntimeError("La synchronisation n'a pas confirmé son succès ; consulter catalog_sync_runs.")
    photo = request(args.public_url + "/functions/v1/cache-catalog-media", headers, {"limit": 20})
    if photo.get("ok") is not True:
        raise RuntimeError("Le remplissage photo n'a pas confirmé son succès ; consulter les journaux.")
    print("Photos : " + json.dumps({k: photo.get(k) for k in ("processed", "cached", "skipped", "failed", "rateLimited")}), flush=True)
    if args.zero_cost:
        print("Sources ouvertes (Wikidata, Wikivoyage) : premier passage…", flush=True)
        try:
            opened = request(args.public_url + "/functions/v1/sync-travel-catalog", headers, {"mode": "open-sources", "triggerSource": "self-hosted-setup"})
            print("Sources ouvertes : " + json.dumps({k: opened.get(k) for k in ("status", "imported", "guides", "facts", "enriched")}), flush=True)
            if opened.get("errors"):
                print("Erreurs signalées : " + json.dumps(opened.get("errors"), ensure_ascii=False)[:800], flush=True)
        except RuntimeError as error:
            # Non bloquant : migrations et cron sont en place, le passage de 05:25 réessaiera.
            print("Avertissement sources ouvertes : " + str(error) + " (voir catalog_sync_runs)", flush=True)
    print(sql("select jobname || ' : ' || schedule || ' ; actif=' || active from cron.job where jobname in ('globelink-daily-catalog','globelink-daily-catalog-media','globelink-catalog-media-extra','globelink-daily-open-sources','globelink-daily-city-sheets','globelink-datatourisme') order by jobname;"))
    print(sql("select 'Lieux OSM : ' || count(*) || ' ; photos stockées : ' || count(*) filter (where tags->>'catalog_image_status'='cached') from public.external_catalog_items where provider='openstreetmap';"))
    sample_path = sql("select tags->>'catalog_image_storage_path' from public.external_catalog_items where provider='openstreetmap' and tags->>'catalog_image_status'='cached' and coalesce(tags->>'catalog_image_storage_path','') <> '' limit 1;")
    if sample_path:
        sample_url = args.public_url + "/storage/v1/object/public/catalog-media/" + quote(sample_path, safe="/")
        try:
            with urllib.request.urlopen(urllib.request.Request(sample_url, method="HEAD"), timeout=20) as response:
                if not response.headers.get("Content-Type", "").startswith("image/"):
                    raise RuntimeError("Le stockage ne renvoie pas une image pour la photo de contrôle.")
            print("Photo de contrôle accessible depuis l'URL publique.")
        except urllib.error.URLError:
            raise RuntimeError("Photo de contrôle inaccessible : vérifier la copie du stockage et le tunnel.") from None
    else:
        print("Aucune photo réutilisable stockée pour l'instant ; vérifier les compteurs et les sources des lieux.")
    if args.city_sheets:
        print("Fiches villes : premier passage…", flush=True)
        try:
            sheets = request(args.public_url + "/functions/v1/sync-travel-catalog", headers, {"mode": "city-sheets", "triggerSource": "self-hosted-setup"})
            print("Fiches villes : " + json.dumps({k: sheets.get(k) for k in ("status", "areas", "generated", "unchanged", "unpublished")}), flush=True)
        except RuntimeError as error:
            # Non bloquant : la tâche de 05:55 UTC réessaiera.
            print("Avertissement fiches villes : " + str(error) + " (voir catalog_sync_runs)", flush=True)
        print(sql("select 'Fiches villes publiées : ' || count(*) filter (where published and not admin_hidden) || ' sur ' || count(*) from public.catalog_city_sheets;"))
    print("Installation terminée. Les prochaines exécutions utiliseront le Raspberry.")


if __name__ == "__main__":
    try:
        main()
    except (RuntimeError, OSError, ValueError) as error:
        print("ARRÊT : " + str(error), file=sys.stderr)
        sys.exit(1)
