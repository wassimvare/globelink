# GlobeLink à 0 € : recherche, planificateur et sources ouvertes

Branche : `feature/zero-cost-search`, à ne pas fusionner dans `main` sans revue.

GlobeLink n'utilise plus Gemini ni Google Places/Maps. L'IA est remplacée par
trois briques sans modèle et sans clé payante, toutes hébergées sur le Supabase
auto-hébergé du Raspberry Pi 4 :

1. **Recherche GlobeLink** : recherche plein texte PostgreSQL et compréhension
   de la question par règles.
2. **Planificateur à règles** (IA+) : programme jour par jour calculé à partir
   du catalogue.
3. **Collecte de sources ouvertes** : Wikivoyage, Wikidata, OpenStreetMap,
   météo MET Norway et flux RSS, via la fonction `sync-travel-catalog`.

Aucune de ces briques n'ajoute de service lourd : tout repose sur PostgreSQL,
`pg_cron` et les Edge Functions déjà présents.

## Architecture

```
Navigateur ──► Vercel (TanStack Start)
                 │  ai-free.functions.ts, /api/chat ─► search_catalog()  (RPC PostgreSQL)
                 │  ai-pro / ai-trip / phase3 …      ─► src/lib/planner/ (règles, k-means)
                 │  trip-weather, phase3             ─► src/lib/weather/ (MET Norway, cache)
                 ▼
Raspberry Pi 4 : Supabase auto-hébergé
  PostgreSQL : external_catalog_items (+ tsvector, unaccent, pg_trgm, index GIN)
               catalog_area_facts, catalog_area_guides, weather_forecast_cache
               catalog_source_settings, catalog_rss_feeds, catalog_sync_runs
  pg_cron    : 04:15 catalogue OSM · 04:45 photos Wikimedia · 05:25 sources ouvertes (UTC)
  Edge Functions : sync-travel-catalog (connecteurs), cache-catalog-media (photos)
```

### Étape 1 : Google retiré

- Le routage du catalogue est devenu : catalogue local → sources publiques. Le
  dernier recours Google est supprimé.
- Photos : Wikimedia Commons uniquement, avec leur licence. Sans photo libre, la
  fiche affiche une illustration neutre de sa catégorie, jamais d'image inventée.
- Logos d'hôtels : icône de catégorie.
- Carte : tuiles OpenStreetMap ouvertes, sans Google ni clé. Voir
  « Tuiles de carte » plus bas.
- Contrôle : `grep -ri "googleapis\|GOOGLE_PLACES\|GOOGLE_MAPS" src supabase`
  ne renvoie rien (vérifié aussi par `npm run check:zero-cost`).

### Étape 2 : Recherche GlobeLink

- Migration `20261216120000_zero_cost_search_engine.sql` :
  - document de recherche multilingue (français et anglais) avec `unaccent` ;
  - `pg_trgm` pour les fautes de frappe, index GIN ;
  - fonction `search_catalog()`. Elle classe par pertinence, distance, qualité
    de la fiche (photo, horaires, description) et fraîcheur.
- `src/lib/search/query-parser.ts` extrait la ville, la catégorie, le budget et
  les contraintes par dictionnaires (« resto pas cher à Lisbonne »).
- `answer-composer.ts` écrit un court texte à partir de modèles de phrases.
  Les prix et horaires y sont toujours présentés comme indicatifs.
- Chaque fiche affiche sa source, son auteur, sa licence et un lien vers
  l'original (`SearchResultCards`, `source-attribution.ts`).
- Les fiches Wikivoyage renvoient vers l'historique des auteurs. Les fiches RSS
  portent un badge « À vérifier ».
- Quand la ville est connue, un bloc « Infos pratiques » affiche :
  - la fiche Wikidata : monnaie, langue, fuseau, site officiel ;
  - les guides « Aller » et « Circuler » de Wikivoyage, chacun avec sa source.

### Étape 3 : Planificateur à règles et modération

- `src/lib/planner/trip-planner.ts` construit le programme :
  1. il choisit les lieux par score ;
  2. il les regroupe par quartier (k-means) ;
  3. il ordonne chaque journée pour limiter les trajets (plus proche voisin) ;
  4. il tient compte des horaires connus, place les repas aux bonnes heures,
     respecte le budget et évite les doublons sur le séjour.
- Sortie au format Markdown existant. « Appliquer au carnet » écrit dans
  `trip_days` et `trip_entries`. Les budgets vont dans `trip_expenses`, en
  catégorie « Prévision IA+ » : ce ne sont jamais des dépenses réelles.
- La modération (`src/lib/moderation/place-rules.ts`) applique des règles :
  - mots interdits et données personnelles ;
  - liens suspects et coordonnées incohérentes ;
  - doublons.

  L'administrateur garde la décision finale.
- `ai-gateway.server.ts` reste disponible derrière `AI_PROVIDER_ENABLED=false`,
  pour rebrancher plus tard une IA payante sans réécrire le code.

### Étape 4 : collecte depuis des sources ouvertes

`supabase/functions/sync-travel-catalog/` contient un module par connecteur :

| Module | Rôle |
| --- | --- |
| `connectors/shared.ts` | User-Agent identifiable, délais, `Retry-After`, normalisation, déduplication |
| `connectors/osm.ts` | Lieux Overpass + horaires, accessibilité, site web, cuisine, patrimoine |
| `connectors/wikivoyage.ts` | Voir, Faire, Manger, Se loger (fiches) ; Aller, Circuler (guides), fr et en |
| `connectors/wikidata.ts` | Fiche de ville, enrichissement des monuments |
| `connectors/rss.ts` | Flux d'offices de tourisme (optionnel), robots.txt |
| `open-sources.ts` | Orchestration, quotas, rotation des zones, journal |

Règles communes à tous les connecteurs :

- **Normalisation** vers `external_catalog_items`. Chaque fiche garde
  `provider`, `source_url` et sa licence dans `tags`.
- **Déduplication** :
  - un même identifiant source n'est jamais importé deux fois (upsert sur
    `provider,external_id`) ;
  - même élément Wikidata ;
  - ou nom proche (similarité ≥ 0,8) à moins de 150 m.

  Un doublon d'un lieu OSM est **masqué** (`published=false`, `duplicate_of`),
  jamais supprimé. Le lieu OSM reçoit le lien Wikivoyage.
- **Liste de blocage** : `external_catalog_blocks` est respectée. Un élément
  supprimé par l'admin ne revient pas.
- **Expiration** :
  - fiches Wikivoyage : 40 jours ;
  - fiches RSS : 21 jours ;
  - fiches Wikidata : 120 jours ;
  - guides : 40 jours.

  Le nettoyage existant (`cleanup_stale_external_catalog`, 45 jours) s'applique
  aussi aux fiches Wikivoyage et RSS qui n'ont pas été renouvelées.
- **Journal** : `catalog_sync_runs` (`run_kind = 'open-sources'`), avec le
  statut et l'erreur de chaque source dans `catalog_source_settings`.
- **Quotas par passage** (réglables, avec un plafond codé en dur) :

  | Source | Par défaut | Plafond |
  | --- | --- | --- |
  | OSM | 4 zones | 6 |
  | Wikivoyage | 2 zones | 4 |
  | Wikidata | 2 zones | 4 |
  | RSS | 5 flux | 10 |

  Les requêtes partent une à la fois, avec une pause de 1,2 s. Les zones les
  moins récemment synchronisées passent en premier.
- **Planification** : `globelink-daily-open-sources` à 05:25 UTC, décalée des
  tâches de 04:15 et 04:45.
- **Administration > Catalogue web > Sources ouvertes** :
  - activation, quota et contact de chaque source ;
  - acceptation des conditions MET Norway ;
  - gestion des flux RSS ;
  - synchronisation manuelle, planification et journal des passages.

  Chaque action est inscrite dans `admin_audit_log`.

## Sources et licences

| Source | Usage | Licence | Attribution affichée |
| --- | --- | --- | --- |
| OpenStreetMap (Overpass, Nominatim, tuiles) | lieux, horaires, géocodage, carte | [ODbL 1.0](https://www.openstreetmap.org/copyright) | « Contributeurs OpenStreetMap · ODbL » |
| Wikivoyage fr et en (API MediaWiki) | fiches et guides | [CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/) | lien vers la section, l'historique des auteurs et la licence |
| Wikidata (SPARQL) | villes et monuments | [CC0 1.0](https://creativecommons.org/publicdomain/zero/1.0/) | « Wikidata · CC0 » |
| Wikimedia Commons | photos | licence propre à chaque image | auteur, licence et lien de chaque image |
| MET Norway (api.met.no) | prévisions à 9 jours | [CC BY 4.0 / NLOD 2.0](https://api.met.no/doc/License) | « Données météo : MET Norway… CC BY 4.0 » |
| Flux RSS d'offices de tourisme | événements (optionnel) | licence déclarée par l'admin pour chaque flux | titre, auteur et licence du flux, badge « À vérifier » |

### Choix de la source météo

- **Open-Meteo est écarté.** Son API gratuite est réservée à l'usage non
  commercial ; l'usage commercial passe par un abonnement payant
  (<https://open-meteo.com/en/terms>, <https://open-meteo.com/en/pricing>).
  Le géocodage Open-Meteo, soumis aux mêmes conditions, a aussi été retiré.
- **MET Norway convient** :
  - usage commercial autorisé (<https://docs.api.met.no/doc/FAQ>) ;
  - données NLOD 2.0 et CC BY 4.0, avec le crédit « MET Norway »
    (<https://www.met.no/En/Free-Meteorological-Data/Licensing-And-Crediting>).
- **Obligations MET Norway** (<https://docs.api.met.no/doc/TermsOfService>) et
  ce que fait GlobeLink pour les respecter :
  - User-Agent identifiable avec contact : `GlobeLink/1.0 (contact)` ;
  - coordonnées à 4 décimales au plus : GlobeLink arrondit à 2 (environ 1 km) ;
  - respect de `Expires` et `If-Modified-Since` : cache PostgreSQL d'au moins
    3 h, avec revalidation ;
  - pas de collecte de masse : une requête à la fois, à la demande uniquement.
- **Ces conditions sont un accord juridique** qu'une personne responsable doit
  lire et accepter. La météo reste donc **désactivée** tant qu'un administrateur
  n'a pas coché l'acceptation et saisi un contact dans l'administration.
- **Météo passée et saisonnière** : plus disponible, faute de source libre
  utilisable commercialement. Le carnet l'indique clairement.

### Politesse envers les services ouverts

- User-Agent `GlobeLinkCatalogBot/1.0 (+contact)`. Le contact se règle dans
  l'administration.
- Wikimedia : `maxlag=5`, une requête à la fois, nouvel essai si `Retry-After`
  ne dépasse pas 30 s.
- Overpass : timeout de 25 s, taille limitée, rotation par zones, quelques
  zones par jour (<https://dev.overpass-api.de/overpass-doc/en/preface/commons.html>).
- Nominatim : 1 requête/s au plus, cache, gazetteer local d'abord
  (<https://operations.osmfoundation.org/policies/nominatim/>).
- Tuiles OSM : pas de forte charge sur `tile.openstreetmap.org`
  (<https://operations.osmfoundation.org/policies/tiles/>).
- RSS : HTTPS obligatoire, robots.txt vérifié avant chaque lecture, 2 Mo au plus.
- Aucun scraping de pages web : uniquement des API et des flux publiés pour
  être réutilisés.

## Installation sur le Raspberry

Toutes les commandes se lancent **sur le Raspberry**, depuis une copie à jour
de la branche. Rien n'est déployé tant que vous ne les lancez pas.

### 1. Récupérer la branche

```bash
cd ~/globelink && git fetch origin feature/zero-cost-search && git checkout feature/zero-cost-search
```

### 2. Sauvegarder avant toute migration

Le script de l'étape 3 fait sa propre sauvegarde. Une sauvegarde complète
manuelle reste recommandée, en plus et hors du Raspberry. Remplacez
`NOM_CONTENEUR_DB` par le conteneur `supabase/postgres` (`docker ps`) :

```bash
sudo docker exec -u postgres NOM_CONTENEUR_DB pg_dump -U postgres -d postgres -Fc -f /tmp/globelink-avant-zero-cout.dump
```

```bash
sudo docker cp NOM_CONTENEUR_DB:/tmp/globelink-avant-zero-cout.dump ~/globelink-avant-zero-cout.dump
```

Copiez ensuite ce fichier sur un autre support (disque externe, ordinateur).

### 3. Vérifier puis installer

Inspection sans modification :

```bash
sudo python3 scripts/setup-catalog-selfhost.py --public-url https://raspberrypi.tailaa3fb6.ts.net --check-only
```

Installation avec les migrations « zéro coût » :

```bash
sudo python3 scripts/setup-catalog-selfhost.py --public-url https://raspberrypi.tailaa3fb6.ts.net --zero-cost
```

Avec `--zero-cost`, le script :

1. sauvegarde les fonctions, le schéma et le **schéma public complet**
   (`public-full.dump`) sous `/var/backups/globelink-catalog/AAAAMMJJ-HHMMSS/` ;
2. copie les fonctions `sync-travel-catalog` (avec `connectors/` et
   `open-sources.ts`, sans les tests) et `cache-catalog-media` ;
3. applique dans **une seule transaction** les migrations du catalogue, puis
   `20261216120000_zero_cost_search_engine.sql` et
   `20261217120000_zero_cost_open_sources.sql`. Elles sont idempotentes ;
4. configure les tâches de 04:15, 04:45 et 05:25 ;
5. redémarre le conteneur des fonctions ;
6. lance un passage du catalogue, puis un premier passage des sources ouvertes.
   Ce dernier n'est pas bloquant.

Les migrations ne suppriment ni comptes, ni publications, ni fiches du
catalogue. Le script peut être relancé.

### 4. Activer ce qui doit l'être dans l'administration

Dans Administration > Catalogue web > Sources ouvertes :

- renseigner le **contact du robot** (e-mail ou page https) pour Wikivoyage et
  Wikidata ;
- **météo** : lire les conditions MET Norway, les accepter si vous êtes
  d'accord, saisir un contact, puis activer ;
- **flux RSS** : n'ajouter que des flux dont la licence permet la
  réutilisation. Ils sont créés désactivés.

### Annuler (rollback)

```bash
sudo docker exec -i -u postgres NOM_CONTENEUR_DB psql -v ON_ERROR_STOP=1 -U postgres -d postgres < supabase/rollback/20261217120000_zero_cost_open_sources.down.sql
```

```bash
sudo docker exec -i -u postgres NOM_CONTENEUR_DB psql -v ON_ERROR_STOP=1 -U postgres -d postgres < supabase/rollback/20261216120000_zero_cost_search_engine.down.sql
```

Les rollbacks retirent les tables, fonctions, colonnes et tâches ajoutées. Ils
ne suppriment pas les fiches Wikivoyage ou RSS déjà importées : une requête
commentée dans le fichier permet de les masquer. Pour revenir aux anciennes
fonctions, recopiez le dossier sauvegardé dans le volume des fonctions, puis
redémarrez le conteneur. Une restauration complète depuis `public-full.dump`
(`pg_restore`) ne se fait qu'après avoir examiné les différences.

## Vercel

Le déploiement Vercel se fait depuis votre compte, après revue de la branche.
Si vous déployez la branche en préversion :

```bash
vercel deploy
```

Variables à **retirer** côté Vercel, et côté Raspberry si elles y figurent :

| Variable | Raison |
| --- | --- |
| `GOOGLE_PLACES_API_KEY`, `GLOBELINK_GOOGLE_PLACES_API_KEY` | Google Places supprimé |
| `GOOGLE_MAPS_API_KEY`, `VITE_GOOGLE_MAPS_API_KEY` et autres `VITE_GOOGLE_*` liées aux cartes | Google Maps supprimé |
| `GEMINI_API_KEY`, `GEMINI_MODEL`, `GEMINI_FALLBACK_MODEL` | Gemini supprimé |
| `LOVABLE_API_KEY` | ancienne passerelle IA, plus utilisée |

À ne pas confondre : `VITE_ENABLE_GOOGLE_AUTH` concerne la connexion avec un
compte Google via Supabase. Elle est gratuite et reste inchangée.

Variables **à ne pas ajouter** sans décision de votre part (services
potentiellement payants, inactifs sans clé) : `TAVILY_API_KEY`, `BOOKING_*`,
`TRIPADVISOR_*`, `GETYOURGUIDE_*`, `YELP_*`, `AMADEUS_*`, `TICKETMASTER_API_KEY`,
`AI_PROVIDER_*`. `AI_PROVIDER_ENABLED` doit rester absente ou valoir `false`.

Variables facultatives pour le géocodage Nominatim : `GEOCODING_USER_AGENT`,
`GEOCODING_EMAIL` (contact demandé par la politique Nominatim).

### Tuiles de carte

Par défaut, la carte utilise `tile.openstreetmap.org`. Un usage commercial y
est permis si l'on respecte la politique d'usage : attribution visible, pas de
préchargement massif, pas de téléchargement hors ligne. Ce serveur
communautaire n'est pas garanti et peut bloquer un trafic jugé trop lourd.

Quand le trafic augmente, passez à un autre fournisseur compatible avec un usage
commercial, sans changer le code :

- `VITE_MAP_TILE_URL` : modèle `https://…/{z}/{x}/{y}.png`. Une URL contenant
  une clé d'API est refusée, pour ne pas l'exposer au navigateur ;
- `VITE_MAP_TILE_ATTRIBUTION` : crédit exigé par le fournisseur ;
- `VITE_MAP_TILE_MAX_ZOOM` : facultatif, entre 10 et 20.

Un fournisseur payant ou un hébergement de tuiles sur le Pi nécessite votre
accord.

## Google Cloud

À faire vous-même dans la console Google Cloud, une fois la branche en
production :

1. supprimer ou restreindre les clés d'API Places et Maps ;
2. désactiver les API « Places API », « Maps JavaScript API » et
   « Geocoding API » si plus rien ne les utilise ;
3. vérifier qu'aucune facturation n'est rattachée au projet.

Ne touchez pas au client OAuth si la connexion avec Google est utilisée.

## Tests et contrôles

```bash
npm test
```

```bash
npm run check:zero-cost
```

```bash
npm run check:phase7
```

- `check:zero-cost` vérifie au niveau 4 :
  - qu'il ne reste aucune référence Google ;
  - qu'aucune fonction gratuite n'appelle la passerelle IA ;
  - que les connecteurs sont présents et testés ;
  - qu'Open-Meteo n'est plus appelé ;
  - que la météo est coupée sans acceptation des conditions ;
  - que le User-Agent est identifiable, que le rollback existe et que le cron
    est décalé.
- Chaque connecteur a ses tests, sans réseau, dans
  `supabase/functions/sync-travel-catalog/**/*.test.ts`. L'orchestration est
  testée avec une base factice (`testing/fake-db.ts`).
- Vérifié pendant le développement, sur une base PostgreSQL locale :
  - une vraie synchronisation Wikidata + Wikivoyage de Lisbonne a donné
    59 fiches, 4 guides et la fiche de ville, sans erreur ;
  - ces fiches sont trouvées par `search_catalog` (« que voir à Lisbonne »,
    « hôtel à Lisbonne », « tour de belem ») ;
  - `get_area_guide('Lisbonne')` renvoie les infos pratiques avec leurs
    licences ;
  - les migrations s'appliquent deux fois sans erreur (idempotentes) et leur
    rollback fonctionne.

## Limites connues

- **Météo** :
  - prévisions à 9 jours seulement ;
  - pas de météo passée ni saisonnière ;
  - désactivée tant que les conditions MET Norway ne sont pas acceptées.
- **Wikivoyage en anglais** : les grandes villes renvoient vers des pages de
  quartier (Lisbon : 8 fiches en anglais contre 51 en français). Les pages de
  quartier ne sont pas parcourues.
- **Identifiants Wikidata de Wikivoyage** : ils sont parfois faux.
  L'enrichissement n'a lieu que si l'élément est à moins de 1 km ; sinon la
  fiche est marquée `wikidata_mismatch`.
- **Couverture** : avec les quotas par défaut, une zone est revisitée tous les
  « nombre de zones ÷ 2 » jours pour Wikivoyage. Au-delà d'environ 80 zones,
  certaines fiches expirent (40 jours) avant d'être renouvelées. Augmentez le
  quota avec prudence (plafond 4).
- **Horaires Wikivoyage** : texte libre, affiché tel quel (« à vérifier »). Le
  filtre « ouvert maintenant » ne s'applique qu'aux horaires au format OSM.
- **Planificateur** : la qualité dépend du catalogue de la ville. Dans une ville
  peu couverte, il le signale (« pas d'autre adresse disponible »).
- **Recherche** : par règles, sans compréhension fine du langage. Les tournures
  inhabituelles peuvent ne pas être comprises ; la page affiche ce qui a été
  compris.
- **Overpass et Wikimedia** : services publics gratuits, parfois saturés. Les
  erreurs sont journalisées et le passage suivant réessaie.
- **Offre IA+** : le contenu a changé (planificateur à règles, plus d'IA
  générative). Les textes de vente, le nom et les CGV doivent être revus par
  vous. Prix et Stripe sont inchangés.
