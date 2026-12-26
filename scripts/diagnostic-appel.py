#!/usr/bin/env python3
"""Diagnostic d'un refus HTTP 401 lors de l'appel des fonctions du catalogue.

Ne modifie rien. N'affiche aucune clé ni secret : seulement leur présence,
leur format, et les réponses HTTP (code et message).

    sudo python3 scripts/diagnostic-appel.py --db-container NOM --public-url https://…
"""

import argparse
import importlib.util
import json
import os
import subprocess
import sys
import urllib.error
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location("setup", ROOT / "scripts/setup-catalog-selfhost.py")
setup = importlib.util.module_from_spec(spec)
spec.loader.exec_module(setup)


def format_cle(valeur):
    if not valeur:
        return "absente"
    if valeur.startswith("eyJ"):
        return f"JWT ({len(valeur)} caractères)"
    if valeur.startswith("sb_publishable_"):
        return "nouvelle clé publique sb_publishable_…"
    if valeur.startswith("sb_secret_"):
        return "clé secrète sb_secret_…"
    return f"autre format ({len(valeur)} caractères)"


def masque(texte, a_cacher):
    for v in a_cacher:
        if v and len(v) >= 8:
            texte = texte.replace(v, "«masqué»")
    return texte


def appel(url, entetes, a_cacher):
    req = urllib.request.Request(url, data=json.dumps({"limit": 1}).encode(), headers=entetes, method="POST")
    try:
        with urllib.request.urlopen(req, timeout=60) as reponse:
            return f"HTTP {reponse.status} : {masque(reponse.read(300).decode(errors='replace'), a_cacher)}"
    except urllib.error.HTTPError as erreur:
        return f"HTTP {erreur.code} : {masque(erreur.read(300).decode(errors='replace'), a_cacher)}"
    except Exception as erreur:  # noqa: BLE001 - diagnostic
        return f"échec : {type(erreur).__name__}"


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--db-container")
    parser.add_argument("--functions-container")
    parser.add_argument("--public-url", required=True, type=setup.public_origin)
    args = parser.parse_args()
    if os.geteuid() != 0:
        raise RuntimeError("Relancer avec sudo.")

    ids = setup.run(["docker", "ps", "-q"]).split()
    containers = json.loads(setup.run(["docker", "inspect", *ids]))
    edge = setup.select_container(containers, "supabase/edge-runtime", args.functions_container)
    settings = setup.env(edge)
    mounts = [m for m in edge["Mounts"] if m["Destination"].rstrip("/") in ("/home/deno/functions", "/app/edge-functions")]
    cible = Path(mounts[0]["Source"])
    destination = mounts[0]["Destination"].rstrip("/")
    config_path = cible / "_shared" / "catalog-runtime.json"
    config = json.loads(config_path.read_text()) if config_path.exists() else {}

    anon = settings.get("SUPABASE_ANON_KEY") or ""
    publishable = settings.get("SUPABASE_PUBLISHABLE_KEY") or json.loads(settings.get("SUPABASE_PUBLISHABLE_KEYS", "{}")).get("default") or ""
    secret_env = settings.get("CATALOG_SYNC_SECRET") or ""
    secret_fichier = config.get("syncSecret") or ""
    a_cacher = [anon, publishable, secret_env, secret_fichier, settings.get("SUPABASE_SERVICE_ROLE_KEY", ""), settings.get("JWT_SECRET", "")]

    print("== Configuration du conteneur des fonctions (valeurs masquées)")
    print(f"  SUPABASE_ANON_KEY : {format_cle(anon)}")
    print(f"  clé publique (SUPABASE_PUBLISHABLE_KEY/S) : {format_cle(publishable)}")
    print(f"  VERIFY_JWT : {settings.get('VERIFY_JWT', 'non défini')}")
    print(f"  CATALOG_SYNC_SECRET (environnement) : {'présent' if secret_env else 'absent'}")
    print(f"  syncSecret (fichier catalog-runtime.json) : {'présent' if secret_fichier else 'absent'}")
    if secret_env and secret_fichier:
        print(f"  les deux secrets sont identiques : {'oui' if secret_env == secret_fichier else 'NON'}")
    lecture = subprocess.run(
        ["docker", "exec", edge["Id"], "sh", "-c", f"test -r {destination}/_shared/catalog-runtime.json && echo oui || echo NON"],
        text=True,
        capture_output=True,
    )
    print(f"  fichier de configuration lisible par les fonctions : {(lecture.stdout or lecture.stderr).strip() or 'inconnu'}")
    utilisateur = subprocess.run(["docker", "exec", edge["Id"], "id", "-un"], text=True, capture_output=True)
    print(f"  utilisateur du conteneur : {(utilisateur.stdout or '?').strip()}")
    st = config_path.stat() if config_path.exists() else None
    if st:
        print(f"  droits du fichier : {oct(st.st_mode & 0o777)} propriétaire uid={st.st_uid} gid={st.st_gid}")

    cle = anon or publishable
    secret = secret_env or secret_fichier
    print("== Appels de test à cache-catalog-media (lot d'une seule photo, comme le fait l'installation)")
    url = args.public_url + "/functions/v1/cache-catalog-media"
    base = {"Content-Type": "application/json", "apikey": cle}
    essais = [
        ("sans secret (doit être refusé par la fonction)", dict(base)),
        ("avec secret", {**base, "x-catalog-sync-secret": secret}),
    ]
    if cle.startswith("eyJ"):
        essais.append(("avec secret + Authorization Bearer", {**base, "x-catalog-sync-secret": secret, "Authorization": "Bearer " + cle}))
    for nom, entetes in essais:
        print(f"  {nom} : {appel(url, entetes, a_cacher)}")

    print("== Dernières lignes utiles des journaux des fonctions")
    journaux = subprocess.run(["docker", "logs", "--tail", "200", edge["Id"]], text=True, capture_output=True)
    lignes = [l for l in (journaux.stdout + journaux.stderr).splitlines() if any(m in l.lower() for m in ("error", "unauthor", "401", "jwt", "denied", "permission"))]
    for ligne in lignes[-12:]:
        print("  " + masque(ligne, a_cacher)[:300])
    print("== Fin du diagnostic. Rien n'a été modifié.")


if __name__ == "__main__":
    try:
        main()
    except (RuntimeError, OSError, ValueError, KeyError, IndexError) as error:
        print("ARRÊT : " + str(error), file=sys.stderr)
        sys.exit(1)
