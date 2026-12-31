# Plus d'activités avec une photo libre

Branche `feature/activites-photos`. Objectif : beaucoup plus de fiches du
catalogue avec une photo, **à 0 €** et **sans risque juridique**. Seules les
photos sous licence libre réutilisable commercialement sont gardées, toujours
avec leur crédit. Sans photo libre, l'interface affiche l'illustration neutre de
la catégorie.

Rien de ceci n'est installé en production tant que vous ne lancez pas les
commandes de la section « Installation sur le Raspberry ».

## Ce qui change

### 1. Recherche de photos Wikimedia pour les lieux existants

Avant, seules les fiches OpenStreetMap qui portaient déjà un tag
`wikimedia_commons`, `wikidata` ou `wikipedia` étaient candidates : d'où
71 photos pour 5 452 lieux.

Le module `supabase/functions/cache-catalog-media/photo-finder.ts` (fonction
`findCatalogPhoto`) essaie maintenant, dans cet ordre :

1. **Tag `wikimedia_commons`** de la fiche, s'il désigne un fichier.
2. **Élément Wikidata** :
   - par le tag `wikidata` ;
   - sinon par le tag `wikipedia` (lien vers l'élément) ;
   - sinon par **nom + coordonnées** : recherche géographique Wikidata autour du
     lieu, puis score de similarité du nom (≥ 0,8 exigé). Distance maximale
     selon la catégorie : 2 km pour un parc, un jardin, une plage ou un zoo,
     600 m pour un château ou des ruines, 150 m pour un restaurant ou un hôtel,
     300 m pour le reste (monuments, musées…). Les éléments « être humain »
     et les listes sont exclus, comme un type de lieu contradictoire
     (une rue pour une église).
3. **Image principale de l'élément (P18)**.
4. **Catégorie Commons de l'élément (P373)** : meilleure image libre de la
   catégorie (évaluations Commons, format paysage, JPEG, largeur).
5. **Recherche géographique Commons** (rayon de 150 à 500 m), pour les
   activités seulement, en ne gardant que les fichiers dont le titre ou la
   description **contient le nom du lieu** (tous les mots significatifs, et le
   même type de lieu). Jamais une photo prise au hasard à proximité.

Sont rejetés :

- les fichiers non libres ou sans licence claire ;
- les licences NC (pas d'usage commercial) ou ND (pas de modification) ;
- les fichiers dont l'auteur manque, sauf domaine public ou CC0 ;
- les logos, cartes, plans, blasons, drapeaux, icônes, schémas, signatures et
  portraits (titre ou catégories de personnes) ;
- les images de moins de 640 px de large, et les formats autres que
  JPEG, PNG ou WebP.

Chaque fiche tentée est marquée dans ses tags :

- `catalog_image_attempted_at` : date de la tentative ;
- `catalog_image_status` et `catalog_image_reason` : `no-reusable-source`,
  `license-or-media-rejected`, `temporary-error` ou `error` ;
- `catalog_image_candidate_file` et `catalog_image_wikidata` : ce qui a été
  examiné.

Une fiche sans résultat n'est pas retentée avant **30 jours**. Une erreur réseau
temporaire (coupure, code 429, 5xx, `maxlag` de Wikimedia) est retentée
après **24 h**.

Le déclencheur `preserve_cached_catalog_image` garde ces marques (et les tags
DATAtourisme) lors de la resynchronisation OpenStreetMap de chaque nuit. Avant,
il ne protégeait que les photos déjà stockées, et seulement pour OpenStreetMap.

### 2. Connecteur DATAtourisme (France)

Module `supabase/functions/sync-travel-catalog/connectors/datatourisme.ts`,
appelé par son propre passage « datatourisme », à 05:40 et 17:40 (heure du
planificateur), avec un budget de 35 s : il s'arrête proprement et reprend au
passage suivant (Edge Runtime auto-hébergé coupe une fonction après environ une
minute). **Désactivé par défaut.**

- **Source** : l'API DATAtourisme v1 (`https://api.datatourisme.fr/v1`), avec
  la clé dans l'en-tête `X-API-Key`. L'ancienne plateforme de flux « diffuseur »
  ferme en 2027 : le connecteur utilise donc l'API.
- **Zones** : uniquement les zones françaises (métropole et outre-mer) déjà
  configurées dans Administration > Catalogue web, en rotation, 2 zones par
  passage par défaut (4 au plus).
- **Contenu importé** : lieux d'intérêt (`placeOfInterest`), circuits (`tour`),
  événements (`entertainmentAndEvent`) dans un rayon autour de chaque zone.
  Les hébergements et restaurants sont exclus.
- **Classement** : musée → `musee`, patrimoine, visites et loisirs →
  `attraction`, nature → `park`, circuit → `activite`, événement → `event`.
- **Événements** : seuls ceux qui ne sont pas terminés sont importés. La fiche
  expire (`valid_until`) le soir de la fin de l'événement ; les autres fiches
  expirent après 45 jours sans nouvelle lecture.
- **Doublons** : un lieu proche d'un lieu OpenStreetMap au nom proche (ou un nom
  contenu dans l'autre, à moins de 80 m) n'est pas créé : la fiche OSM est
  **complétée** (lien DATAtourisme, producteur, description et horaires s'ils
  manquaient, photo libre si elle n'en a pas). Les événements ne sont jamais
  fusionnés.
- **Blocages** : `external_catalog_blocks` est respecté avant toute écriture.
- **Journal** : chaque passage écrit dans `catalog_sync_runs` (nombre importé,
  fusionné, erreurs, clé absente).
- **Débit** : au plus 2 pages de 100 fiches par type et par zone, soit
  12 requêtes par passage au maximum, très loin de la limite de l'API
  (1 000 requêtes par heure).

**Photos DATAtourisme** : gardées seulement si la fiche indique des **droits de
diffusion explicitement ouverts** : Licence Ouverte, CC0, domaine public,
CC BY ou CC BY-SA. Il faut aussi :

- une période de droits valide ;
- un crédit, sauf domaine public ou CC0 ;
- une largeur d'au moins 640 px.

Une mention vague comme « libre de droits » est refusée, car elle ne dit pas
quelle réutilisation est permise.

Ces photos sont hébergées sur les serveurs des producteurs, pas sur Wikimedia.
Elles ne sont jamais affichées par lien direct. Elles ne sont copiées dans le
stockage du Raspberry que si vous cochez « Copier dans le stockage les
photos… » dans la carte DATAtourisme (désactivé par défaut). La copie passe par
un garde réseau :

- adresse https publique uniquement (aucune adresse privée ou Tailscale) ;
- redirections revérifiées ;
- type d'image contrôlé ;
- 8 Mio au plus.

### 3. Affichage

- **Photos stockées** acceptées par l'interface (`cachedCatalogImage`) :
  - dossiers `openstreetmap/`, `wikivoyage/` et `datatourisme/` du stockage ;
  - source Wikimedia Commons (page source sur `commons.wikimedia.org`) ou
    DATAtourisme (page source sur `*.datatourisme.fr`) ;
  - licences CC0, CC BY, CC BY-SA, domaine public et Licence Ouverte.

  Tout le reste est refusé.
- **Crédit photo** sous chaque image (`CatalogImage`) : « Wikimedia Commons ·
  auteur » ou « DATAtourisme · auteur », puis la licence, avec leurs liens.
- **Mention de source** (`CatalogSourceNote`) : source, auteur et licence des
  données, « Complété par DATAtourisme » pour un lieu OSM fusionné, et crédit
  de la photo. Elle figure dans la Recherche GlobeLink et sur la fiche lieu.
- **Dates d'événement** affichées « à vérifier ».
- **Planificateur GlobeLink+** : chaque source de l'aperçu montre sa photo
  stockée et son crédit.
- **Explorer** (carte, activités, destinations) : les photos et crédits
  passent par `CatalogImage`, qui lit les mêmes tags.

Les prix, Stripe et les textes de vente ne sont pas modifiés.

## Sources et licences

| Source | Données | Licence | Crédit affiché |
|---|---|---|---|
| Wikimedia Commons | photos | celle de chaque fichier (CC0, CC BY, CC BY-SA, domaine public) | auteur, licence, lien du fichier |
| Wikidata | identifiant, P18, P373 | CC0 | (sert seulement à trouver la photo) |
| DATAtourisme | lieux, circuits, événements | Licence Ouverte 2.0 (Etalab) | producteur de la fiche, lien DATAtourisme |
| DATAtourisme | photos | droits indiqués dans la fiche, ouverts uniquement | crédit de la fiche, licence, lien DATAtourisme |
| OpenStreetMap | lieux | ODbL 1.0 | « Contributeurs OpenStreetMap » |

Toutes les requêtes portent le User-Agent
`GlobeLinkCatalogBot/1.1 (+https://github.com/wassimvare/globelink; …)`.
Les appels Wikimedia passent `maxlag=5` et une pause de 250 ms entre fiches.
Les seuls hôtes appelés par la recherche de photos sont `www.wikidata.org` et
`commons.wikimedia.org`. Aucun site n'est aspiré.

## Quotas sur le Raspberry

| Tâche | Horaire | Lot | Durée maximale |
|---|---|---|---|
| Photos (existante) | 04:45 | 60 fiches | 45 s de travail |
| Photos, passages supplémentaires (nouveau) | 06:45, 13:45, 20:45 | 40 fiches chacun | 45 s de travail |
| Sources ouvertes (Wikidata, Wikivoyage, RSS) | 05:25 | inchangé | inchangée |
| DATAtourisme (passage séparé) | 05:40 et 17:40 | 2 zones, 35 s au plus | 12 s par requête |

Soit **180 fiches examinées par jour au plus** (contre 60). En pratique, une
fiche coûte entre 2 et 8 appels Wikimedia, et la limite de 45 s (le processus
des fonctions s'arrête vers 60 s) arrête souvent le lot avant la fin. Un
premier passage sur les 5 452 lieux prend donc plusieurs semaines. C'est
volontaire : cela ménage le Pi et les API de Wikimedia. Les horaires évitent
ceux des tâches existantes (04:15, 04:45, 05:25).

Pour suivre la couverture, en tant qu'administrateur (SQL) :

```sql
select * from public.catalog_photo_coverage();
```

## Mesure sur un lot test

Le lot test a été construit à partir d'activités Wikivoyage réelles d'Avignon,
de Nîmes, de Rouen et de Dijon. Chaque fiche a été passée deux fois au
chercheur de photos, sur les vraies API Wikidata et Commons :

- avec ses identifiants ;
- sans identifiants, ce qui simule une fiche OpenStreetMap sans tag `wikidata`.

L'ancien algorithme ne pouvait trouver une photo que pour les fiches avec
identifiant.

Résultat : **la mesure n'a pas pu être faite depuis l'environnement de
développement.** Wikimedia (Wikidata, Commons, Wikivoyage) a répondu « 429,
trop de requêtes » à son adresse réseau partagée pendant plus d'une heure (un
essai toutes les 5 minutes, de 14:34 à 15:44 le 26/12/2026). Le script de mesure
s'est arrêté poliment au lieu de forcer le débit.

Avant cette limitation, un premier passage avait seulement eu le temps de
traiter deux fiches d'Avignon :

| Fiche | Avec identifiants | Sans identifiants |
|---|---|---|
| Place du Palais | photo trouvée (domaine public, auteur Greudin) | aucune correspondance sûre, pas de photo |
| Pont Saint-Bénézet | photo trouvée (CC BY-SA 2.0 fr, auteur Chimigi) | non testé (429) |

Deux fiches ne suffisent pas pour donner un pourcentage. Le Raspberry a sa
propre adresse, et le module traite le code 429 comme une erreur temporaire
(nouvel essai après 24 h).

Overpass (`overpass-api.de`) coupait aussi la connexion depuis l'environnement
de test : aucun lot OpenStreetMap réel n'a pu être mesuré.

### Mesurer sur le Raspberry

Notez le résultat de `catalog_photo_coverage()` juste avant l'installation,
puis après quelques nuits. La colonne `with_photo` donne les fiches gagnées.
Pour voir comment les photos ont été trouvées, et pourquoi les autres fiches
n'en ont pas :

```sql
select tags ->> 'catalog_image_status' as statut,
       coalesce(tags ->> 'catalog_image_method', tags ->> 'catalog_image_reason') as detail,
       count(*)
from public.external_catalog_items
where tags ? 'catalog_image_attempted_at'
group by 1, 2
order by 3 desc;
```

Le statut `cached` indique une photo gagnée. Le détail précise alors la
méthode : `commons-tag` (fichier Commons indiqué par la fiche),
`wikidata-p18` (image de l'élément Wikidata, trouvé par identifiant ou par nom
et coordonnées), `wikidata-category` (catégorie Commons de l'élément) ou
`commons-geosearch` (recherche géographique vérifiée par le nom). Une photo
DATAtourisme affiche `datatourisme`. `no-reusable-source` et
`license-or-media-rejected` signalent des fiches sans photo libre sûre, qui
seront retentées dans 30 jours ; `error` avec `temporary-error` signale une
erreur réseau, retentée dans 24 h.

## Activer DATAtourisme

DATAtourisme est gratuit, mais demande un compte. **Je n'ai rien créé** : ces
étapes sont à faire par vous.

1. Créer un compte sur https://www.datatourisme.fr.
2. Depuis la page « Utiliser les données »
   (https://www.datatourisme.fr/utiliser-les-donnees), demander une **clé
   d'API** (accès gratuit à l'API v1).
3. Ne collez la clé **ni dans le code, ni dans Vercel, ni dans une
   discussion**. Rangez-la dans le coffre (Vault) du Raspberry avec le script,
   qui la demande sans l'afficher :

   ```bash
   sudo python3 scripts/setup-catalog-selfhost.py --public-url https://raspberrypi.tailaa3fb6.ts.net --photos --datatourisme-key
   ```

   Elle est stockée sous le nom `globelink_datatourisme_api_key`. Seul le rôle
   de service peut la lire (`get_datatourisme_api_key()`). L'administration
   voit seulement si elle est renseignée.
4. Dans Administration > Catalogue web > Sources ouvertes, carte
   **DATAtourisme** : vérifier « Clé enregistrée », puis activer la source.
5. Facultatif : cocher « Copier dans le stockage les photos… » pour stocker les
   photos DATAtourisme dont les droits sont ouverts. Sans cette case, seules
   les données (Licence Ouverte) sont importées, et les fiches gardent
   l'illustration de catégorie ou une photo Wikimedia.

Pour changer la clé, relancez la même commande.

## Installation sur le Raspberry

Toutes les commandes se lancent **sur le Raspberry**, depuis une copie à jour
de la branche (ou de `main` une fois la pull request fusionnée par vous).

### Méthode guidée (recommandée)

Récupération de la branche, sauvegarde, vérification puis installation en une
commande (mot de passe sudo demandé) :

```bash
cd ~/globelink && git fetch origin feature/activites-photos && git checkout -B feature/activites-photos origin/feature/activites-photos && GLOBELINK_BRANCHE=feature/activites-photos bash scripts/raspberry-zero-cout.sh installer
```

Sans `GLOBELINK_BRANCHE`, le script installe `main` (la version en production).

### Méthode manuelle

### 1. Récupérer la branche

```bash
cd ~/globelink && git fetch origin feature/activites-photos && git checkout feature/activites-photos
```

### 2. Sauvegarder avant toute migration

Le script fait sa propre sauvegarde complète. Une sauvegarde manuelle
supplémentaire, copiée hors du Raspberry, reste recommandée. Remplacez
`NOM_CONTENEUR_DB` par le conteneur `supabase/postgres` (`docker ps`) :

```bash
sudo docker exec -u postgres NOM_CONTENEUR_DB pg_dump -U postgres -d postgres -Fc -f /tmp/globelink-avant-photos.dump
```

```bash
sudo docker cp NOM_CONTENEUR_DB:/tmp/globelink-avant-photos.dump ~/globelink-avant-photos.dump
```

### 3. Vérifier puis installer

Inspection sans modification :

```bash
sudo python3 scripts/setup-catalog-selfhost.py --public-url https://raspberrypi.tailaa3fb6.ts.net --check-only
```

Installation :

```bash
sudo python3 scripts/setup-catalog-selfhost.py --public-url https://raspberrypi.tailaa3fb6.ts.net --photos
```

Avec `--photos`, le script :

1. sauvegarde les fonctions et le **schéma public complet** sous
   `/var/backups/globelink-catalog/AAAAMMJJ-HHMMSS/` ;
2. copie `sync-travel-catalog` et `cache-catalog-media` (avec
   `photo-finder.ts` et le garde réseau, sans les tests) ;
3. applique dans **une seule transaction** :
   - les migrations existantes du catalogue ;
   - `20261227120000_catalog_activity_photos.sql` ;
   - `20261228120000_datatourisme_connector.sql`.

   Elles sont idempotentes ;
4. programme les passages photo supplémentaires de 06:45, 13:45 et 20:45 ;
5. redémarre le conteneur des fonctions et lance un petit lot photo de contrôle.

Le script peut être relancé. Une fois les photos installées, il réapplique
automatiquement ces migrations à chaque passage, même sans `--photos`. Sinon,
les anciennes migrations remettraient l'ancienne file de photos.

Les migrations ne suppriment ni comptes, ni publications, ni fiches.

## Annuler (rollback)

Dans l'ordre inverse, sur le Raspberry :

```bash
sudo docker exec -i -u postgres NOM_CONTENEUR_DB psql -v ON_ERROR_STOP=1 -U postgres -d postgres < supabase/rollback/20261228120000_datatourisme_connector.down.sql
```

```bash
sudo docker exec -i -u postgres NOM_CONTENEUR_DB psql -v ON_ERROR_STOP=1 -U postgres -d postgres < supabase/rollback/20261227120000_catalog_activity_photos.down.sql
```

- Le premier fichier **dépublie** les fiches DATAtourisme, sans les
  supprimer. Il retire la source DATAtourisme des réglages et ses fonctions,
  et remet la file de photos de l'étape 1.
- La clé reste dans le coffre. Pour la supprimer aussi :

  ```sql
  delete from vault.secrets where name = 'globelink_datatourisme_api_key';
  ```
- Le second fichier retire les passages photo supplémentaires et
  `catalog_photo_coverage()`. Il remet la file de photos et le déclencheur
  d'origine.
- Les photos déjà stockées et leurs crédits restent : elles sont libres et
  créditées.

Pour revenir au code précédent des fonctions, relancez ensuite le script depuis
`main` (sans `--photos`), ou recopiez le dossier sauvegardé sous
`/var/backups/globelink-catalog/…`.

## Tests et contrôles

- `supabase/functions/cache-catalog-media/photo-finder.test.ts` : 17 tests avec
  réponses Wikidata/Commons simulées. Ils couvrent :
  - P18 trouvé, élément trouvé par nom et distance ;
  - rue ou élément lointain rejeté, P373 ;
  - licence non libre rejetée sans photo de repli ;
  - geosearch vérifiée par le nom ;
  - logos, cartes et petites images rejetés ;
  - User-Agent, `maxlag`, 429 et 503 temporaires, hôte interdit.
- `supabase/functions/sync-travel-catalog/connectors/datatourisme.test.ts` et
  `datatourisme-run.test.ts` : extrait de flux simulé. Ils couvrent :
  - activité avec photo libre ;
  - photo sans droits rejetée ;
  - doublon OSM fusionné ;
  - événement passé ignoré ;
  - blocage respecté ;
  - clé absente journalisée ;
  - source désactivée par défaut.
- `src/lib/catalog-storage.test.ts`, `src/lib/search/source-attribution.test.ts`,
  `src/components/CatalogSourceNote.test.tsx` et
  `src/lib/planner/planner-modules.test.ts` : affichage des photos et crédits.
- `node scripts/zero-cost-validate.mjs` vérifie aussi :
  - le module photo et ses refus (640 px, NC/ND) ;
  - les migrations, leurs rollbacks et leur présence dans le script ;
  - le décalage des tâches ;
  - la clé DATAtourisme gardée hors du code.

## Limites connues

- **« Libre de droits » refusé** : beaucoup de photos DATAtourisme portent cette
  mention ambiguë. Elles sont écartées volontairement.
- **Champs DATAtourisme** : la normalisation suit la documentation de l'API v1.
  Sans clé, je n'ai pas pu la confronter à de vraies réponses. Le premier
  passage après activation est à surveiller dans `catalog_sync_runs`.
- **Hôtes d'images** : avec la case « Copier dans le stockage » cochée, le
  Raspberry télécharge des photos hors de Wikimedia (serveurs des producteurs
  DATAtourisme). C'est une extension de la règle « Wikimedia uniquement »,
  donc désactivée tant que vous ne la cochez pas. L'interface, elle, n'affiche
  toujours que des photos stockées sur le Raspberry.
- **Correspondance par nom** : elle reste prudente. Un lieu au nom très générique
  (« Fontaine », « Parc ») n'obtient pas de photo par recherche géographique,
  et des fiches resteront sans photo plutôt qu'avec une photo douteuse.
- **Débit Wikimedia** : en cas de limitation (429), les fiches sont retentées
  après 24 h. La couverture progresse donc par paliers.
- **Mesure réelle** : le gain sur les lieux OpenStreetMap réels ne sera connu
  qu'après quelques nuits sur le Raspberry (`catalog_photo_coverage()`).
