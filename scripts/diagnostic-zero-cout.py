#!/usr/bin/env python3
"""Diagnostic de l'installation « zéro coût » sur le Raspberry.

Rejoue, dans UNE transaction toujours annulée (ROLLBACK), exactement les
étapes SQL de setup-catalog-selfhost.py --zero-cost, et affiche l'étape et le
message d'erreur PostgreSQL. Ne modifie ni la base ni les fichiers. Les clés et
secrets sont masqués dans tout ce qui est affiché.

    sudo python3 scripts/diagnostic-zero-cout.py --db-container NOM
"""

import argparse
import hashlib
import importlib.util
import json
import os
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location("setup", ROOT / "scripts/setup-catalog-selfhost.py")
setup = importlib.util.module_from_spec(spec)
spec.loader.exec_module(setup)


def masque(texte, secrets_a_cacher):
    for valeur in secrets_a_cacher:
        if valeur and len(valeur) >= 8:
            texte = texte.replace(valeur, "«masqué»")
    return texte


def empreinte(dossier):
    h = hashlib.sha256()
    if not dossier.exists():
        return "absent"
    for fichier in sorted(p for p in dossier.rglob("*.ts") if ".test." not in p.name and "testing" not in p.parts):
        h.update(fichier.relative_to(dossier).as_posix().encode())
        h.update(fichier.read_bytes())
    return h.hexdigest()[:12]


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--db-container")
    parser.add_argument("--functions-container")
    args = parser.parse_args()
    if os.geteuid() != 0:
        raise RuntimeError("Relancer avec sudo.")

    ids = setup.run(["docker", "ps", "-q"]).split()
    containers = json.loads(setup.run(["docker", "inspect", *ids]))
    db = setup.select_container(containers, "supabase/postgres", args.db_container)
    edge = setup.select_container(containers, "supabase/edge-runtime", args.functions_container)
    settings = setup.env(edge)
    key = settings.get("SUPABASE_ANON_KEY") or settings.get("SUPABASE_PUBLISHABLE_KEY")
    if not key:
        key = json.loads(settings.get("SUPABASE_PUBLISHABLE_KEYS", "{}")).get("default")
    internal = settings.get("SUPABASE_URL", "").rstrip("/")
    mounts = [m for m in edge["Mounts"] if m["Destination"].rstrip("/") in ("/home/deno/functions", "/app/edge-functions")]
    target = Path(mounts[0]["Source"])
    config_path = target / "_shared" / "catalog-runtime.json"
    previous = json.loads(config_path.read_text()) if config_path.exists() else {}
    secret = settings.get("CATALOG_SYNC_SECRET") or previous.get("syncSecret") or "secret-de-test-diagnostic-0000"
    cache = [key or "", secret or "", settings.get("SUPABASE_SERVICE_ROLE_KEY", "")]
    db_name = setup.env(db).get("POSTGRES_DB", "postgres")

    print("== État des fichiers des fonctions sur le Raspberry")
    for nom in setup.NAMES:
        installe = empreinte(target / nom)
        depot = empreinte(ROOT / "supabase/functions" / nom)
        etat = "nouvelle version" if installe == depot else "ancienne version"
        print(f"  {nom} : {etat}")

    print("== Rôle utilisé et extensions déjà présentes")
    base = ["docker", "exec", "-i", "-u", "postgres", db["Id"], "psql", "-X", "-U", "postgres", "-d", db_name, "-At"]
    infos = subprocess.run(
        base,
        input="select 'rôle=' || current_user || ' superuser=' || rolsuper from pg_roles where rolname = current_user;"
        "select 'extension ' || e.extname || ' (schéma ' || n.nspname || ')' from pg_extension e join pg_namespace n on n.oid = e.extnamespace"
        " where e.extname in ('pg_cron','pg_net','supabase_vault','pg_trgm','unaccent') order by 1;",
        text=True,
        capture_output=True,
    )
    print(masque((infos.stdout + infos.stderr).strip(), cache))

    migrations = ROOT / "supabase/migrations"
    etapes = [
        ("extensions", "create extension if not exists pg_cron with schema pg_catalog; create extension if not exists pg_net with schema extensions; create extension if not exists supabase_vault with schema vault;"),
        ("migration catalogue 1", (migrations / "20260905081916_catalog_local_first_media_cache.sql").read_text()),
        ("migration catalogue 2", (migrations / "20260922164514_catalog_self_hosted_runtime.sql").read_text()),
        ("tâche 04:15", "select public.configure_catalog_daily_cron(" + ",".join(map(setup.sql_literal, [internal, key, secret])) + ");"),
        ("tâche 04:45", "select public.configure_catalog_media_daily_cron();"),
    ]
    for nom in setup.ZERO_COST_MIGRATIONS:
        etapes.append((nom, (migrations / nom).read_text()))
    etapes.append(("tâche 05:25", "select public.configure_catalog_open_sources_cron('25 5 * * *');"))

    script = "\\set ON_ERROR_STOP 1\n\\set VERBOSITY default\nbegin;\n"
    for nom, sql in etapes:
        script += f"\\echo ÉTAPE: {nom}\n{sql}\n"
    script += "\\echo TOUTES LES ÉTAPES PASSENT\nrollback;\n"

    print("== Rejeu des migrations (transaction annulée à la fin, aucune modification)")
    resultat = subprocess.run(base + ["-q"], input=script, text=True, capture_output=True)
    sortie = [l for l in resultat.stdout.splitlines() if l.startswith(("ÉTAPE:", "TOUTES"))]
    erreurs = [
        l
        for l in resultat.stderr.splitlines()
        if l.startswith(("psql:", "ERROR", "ERREUR", "DETAIL", "DÉTAIL", "HINT", "ASTUCE", "CONTEXT", "CONTEXTE"))
    ]
    for ligne in sortie[-3:]:
        print("  " + ligne)
    for ligne in erreurs[:12]:
        print("  " + masque(ligne, cache)[:400])
    if resultat.returncode == 0 and not erreurs:
        print("  Aucune erreur SQL : le problème vient d'une autre commande.")
    print("== Fin du diagnostic. Rien n'a été modifié.")


if __name__ == "__main__":
    try:
        main()
    except (RuntimeError, OSError, ValueError, KeyError, IndexError) as error:
        print("ARRÊT : " + str(error), file=sys.stderr)
        sys.exit(1)
