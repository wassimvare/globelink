#!/usr/bin/env bash
# Installation guidée de GlobeLink « zéro coût » sur le Raspberry.
#
#   inspecter (par défaut) : récupère la branche, sauvegarde la base, puis
#                            vérifie l'installation SANS RIEN MODIFIER.
#   installer              : même chose, puis installe (--zero-cost, et --photos,
#                            --city-sheets si la version récupérée les propose ;
#                            propose d'enregistrer la clé DATAtourisme).
#
# Usage, sur le Raspberry :
#   curl -fsSL https://raw.githubusercontent.com/wassimvare/globelink/main/scripts/raspberry-zero-cout.sh -o /tmp/gl.sh && bash /tmp/gl.sh
#   bash /tmp/gl.sh installer
#   GLOBELINK_BRANCHE=feature/activites-photos bash /tmp/gl.sh installer
# (le script est téléchargé dans un fichier, pas envoyé à bash par un tube :
#  sudo et les outils appelés peuvent ainsi lire le clavier sans problème)

set -euo pipefail

# Le script change de branche pendant son exécution : il se relance d'abord
# depuis une copie temporaire, pour que bash ne lise pas un fichier modifié.
if [ -z "${GL_COPIE:-}" ]; then
  COPIE="$(mktemp /tmp/globelink-install.XXXXXX.sh)"
  cp "$0" "$COPIE"
  GL_COPIE=1 exec bash "$COPIE" "$@"
fi

MODE="${1:-inspecter}"
# Branche installée : main par défaut (version en production). Pour tester une
# branche : GLOBELINK_BRANCHE=feature/activites-photos bash scripts/raspberry-zero-cout.sh installer
BRANCHE="${GLOBELINK_BRANCHE:-main}"
DEPOT="https://github.com/wassimvare/globelink"
DOSSIER="$HOME/globelink"
URL_PUBLIQUE="https://raspberrypi.tailaa3fb6.ts.net"
STAMP="$(date +%Y%m%d-%H%M%S)"
RAPPORT="$HOME/globelink-rapport-$STAMP.txt"

if [ "$MODE" != "inspecter" ] && [ "$MODE" != "installer" ]; then
  echo "Mode inconnu : $MODE (utilise « inspecter » ou « installer »)."
  exit 1
fi

etape() { printf '\n===== %s =====\n' "$1"; }
arret() {
  printf '\nARRÊT : %s\nRien de plus n'"'"'a été fait. Envoie ce message à Claude.\n' "$1"
  exit 1
}

exec > >(tee -a "$RAPPORT") 2>&1

etape "1/4 Récupération du code (branche $BRANCHE)"
command -v git >/dev/null || arret "git n'est pas installé."
if [ ! -d "$DOSSIER/.git" ]; then
  git clone "$DEPOT" "$DOSSIER" || arret "impossible de télécharger le dépôt."
fi
cd "$DOSSIER"
if [ -n "$(git status --porcelain --untracked-files=no)" ]; then
  arret "le dossier $DOSSIER contient des modifications locales. Je n'y touche pas."
fi
git fetch origin "$BRANCHE" || arret "impossible de récupérer la branche."
git checkout -B "$BRANCHE" "origin/$BRANCHE" >/dev/null 2>&1 || arret "impossible de passer sur la branche."
echo "Version : $(git log --oneline -1)"

etape "2/4 Recherche de la base de données"
sudo -v || arret "mot de passe sudo refusé."
# Image exacte « supabase/postgres » (pas « supabase/postgres-meta »).
BASES="$(sudo docker ps --format '{{.Names}} {{.Image}}' \
  | awk '{ split($2, a, "@"); n = a[1]; sub(/:[^:\/]*$/, "", n); if (n ~ /(^|\/)supabase\/postgres$/) print $1 }')"
NB_BASES="$(printf '%s\n' "$BASES" | grep -c . || true)"
[ "$NB_BASES" -ge 1 ] || arret "conteneur de la base Supabase introuvable (docker ps)."
[ "$NB_BASES" -eq 1 ] || arret "plusieurs bases Supabase trouvées : $(echo "$BASES" | tr '\n' ' ')"
BASE="$BASES"
echo "Base trouvée : $BASE"

etape "3/4 Sauvegarde complète de la base"
SAUVEGARDE="$HOME/globelink-avant-zero-cout-$STAMP.dump"
sudo docker exec -u postgres "$BASE" pg_dump -U postgres -d postgres -Fc -f "/tmp/globelink-$STAMP.dump" \
  || arret "la sauvegarde a échoué."
sudo docker cp "$BASE:/tmp/globelink-$STAMP.dump" "$SAUVEGARDE" || arret "copie de la sauvegarde impossible."
sudo docker exec "$BASE" rm -f "/tmp/globelink-$STAMP.dump" || true
sudo chown "$(id -u):$(id -g)" "$SAUVEGARDE"
[ -s "$SAUVEGARDE" ] || arret "la sauvegarde est vide."
echo "Sauvegarde : $SAUVEGARDE ($(du -h "$SAUVEGARDE" | cut -f1))"

etape "4/4 Vérification de l'installation (aucune modification)"
sudo python3 scripts/setup-catalog-selfhost.py --public-url "$URL_PUBLIQUE" --db-container "$BASE" --check-only \
  || arret "la vérification a signalé un problème (voir ci-dessus)."

if [ "$MODE" = "inspecter" ]; then
  printf '\nINSPECTION TERMINÉE. Rien n'"'"'a été modifié.\nRapport : %s\nEnvoie ce rapport à Claude avant d'"'"'installer.\n' "$RAPPORT"
  exit 0
fi

etape "Installation zéro coût"
OPTIONS=(--zero-cost)
# Photos d'activités : seulement si la version récupérée sait les installer.
if grep -q -- '"--photos"' scripts/setup-catalog-selfhost.py; then
  OPTIONS+=(--photos)
fi
# Fiches villes : seulement si la version récupérée sait les installer.
if grep -q -- '"--city-sheets"' scripts/setup-catalog-selfhost.py; then
  OPTIONS+=(--city-sheets)
fi
# Clé DATAtourisme : demandée seulement si on le souhaite ; saisie masquée par le
# script Python, jamais affichée ni écrite dans le rapport.
if grep -q -- '"--datatourisme-key"' scripts/setup-catalog-selfhost.py && [ -t 0 ]; then
  read -r -p "Enregistrer (ou remplacer) la clé API DATAtourisme maintenant ? [o/N] " REPONSE_DT </dev/tty || REPONSE_DT=""
  case "$REPONSE_DT" in
    o|O|oui|OUI|y|Y) OPTIONS+=(--datatourisme-key) ;;
  esac
fi
echo "Options : ${OPTIONS[*]}"
sudo python3 scripts/setup-catalog-selfhost.py --public-url "$URL_PUBLIQUE" --db-container "$BASE" "${OPTIONS[@]}" \
  || arret "l'installation s'est arrêtée. La sauvegarde est dans $SAUVEGARDE."
printf '\nINSTALLATION TERMINÉE.\nSauvegarde : %s\nRapport : %s\n' "$SAUVEGARDE" "$RAPPORT"
