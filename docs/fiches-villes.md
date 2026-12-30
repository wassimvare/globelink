# Fiches villes (Fiches GlobeLink)

Chaque nuit, le Raspberry prépare une **Fiche GlobeLink** par ville et par
langue (français, anglais) à partir des données ouvertes déjà collectées. La
Recherche GlobeLink s'en sert pour répondre aux questions courantes (« que faire
à Lisbonne ? », « Lisbonne en 3 jours »…). Il n'y a **aucune IA** et aucun coût :
les fiches sont assemblées par règles, et chaque information garde sa source,
sa licence et sa date.

## Fonctionnement

### 1. Les données (déjà collectées)

`supabase/functions/sync-travel-catalog` collecte déjà, pour chaque zone
surveillée :

| Donnée | Source | Table |
|---|---|---|
| Introduction, « Comprendre », climat, quartiers, sécurité, « Aller », « Circuler » | Wikivoyage fr/en | `catalog_area_guides` |
| Lieux « Voir », « Faire », « Manger », « Se loger », avec les prix écrits par les contributeurs | Wikivoyage | `external_catalog_items` |
| Lieux, horaires, accessibilité, photos Wikimedia Commons libres | OpenStreetMap (+ Commons) | `external_catalog_items` |
| Population, monnaie, langues, fuseau horaire, site officiel | Wikidata | `catalog_area_facts` |

Le connecteur Wikivoyage garde désormais aussi l'introduction, « Comprendre »
(et sa sous-section climat), les quartiers et la sécurité. La fonction
`get_area_guide` (encart « Infos pratiques » de la recherche) ne lit toujours
que « Aller » et « Circuler ».

### 2. La génération (05:55 UTC)

Le mode `city-sheets` de `sync-travel-catalog` (`city-sheets-run.ts` et
`city-sheets.ts`) :

1. demande à PostgreSQL (`catalog_city_sheet_sources()`) une **empreinte** des
   données de chaque zone : guides (révision et contenu), faits Wikidata, lieux
   publiés (titre, description, prix, photo) ;
2. ne traite que les zones **dont l'empreinte a changé**, ou jamais traitées,
   dans la limite du **quota par passage** (10 par défaut, 50 au plus) ;
3. assemble la fiche **par règles** : premières phrases des sections, listes,
   nettoyage du balisage wiki, sélection des lieux (photo libre en priorité) ;
4. ne réécrit pas une fiche au **contenu identique** (empreinte SHA-256) ;
5. ne **publie** une fiche que si elle contient un texte propre à la ville
   (présentation, ou au moins deux rubriques). Une zone qui n'a que les liens
   officiels reste non publiée ;
6. journalise le passage dans `catalog_sync_runs` (`run_kind = 'city-sheets'`).

Le travail est léger (quelques requêtes SQL par zone, aucun appel réseau
externe) et tient sur un Raspberry Pi 4.

### 3. Les rubriques

Une rubrique **sans donnée n'apparaît pas**.

| Rubrique | Contenu | Source |
|---|---|---|
| Présentation | premières phrases de l'introduction et de « Comprendre » | Wikivoyage |
| Quand partir | sous-section climat, **seulement si elle existe** | Wikivoyage |
| Se déplacer | « Sur place » (Circuler) et « Y aller » (Aller) | Wikivoyage |
| Quartiers | liste des quartiers | Wikivoyage |
| Incontournables | lieux « Voir / Faire » du catalogue, photo libre en priorité | OSM, Wikivoyage |
| Manger, Dormir | adresses du catalogue dans la langue de la fiche | Wikivoyage, OSM |
| Budget | **prix recopiés tels qu'écrits** dans Wikivoyage, avec la date de la fiche | Wikivoyage |
| Sécurité et formalités | liens officiels (France Diplomatie, Ariane, OMS ; GOV.UK, travel.state.gov, OMS en anglais) et extrait « Sécurité » s'il existe | sites officiels, Wikivoyage |
| Infos pratiques | population, monnaie, langues, fuseau, site officiel | Wikidata |

**Aucun chiffre n'est inventé** : pas de budget calculé, pas de température,
pas de prix estimé. Le seul chiffre calculé ailleurs dans GlobeLink
(estimations du planificateur GlobeLink+) n'apparaît jamais dans une fiche.

### 4. Les questions courantes

`src/lib/search/question-intent.ts` reconnaît par règles, en français et en
anglais :

| Question | Rubriques utilisées |
|---|---|
| « que faire à X », « incontournables », *things to do* | Incontournables, Quartiers |
| « X en N jours », « un week-end à X », *X in 2 days* | programme du planificateur à règles (3 jours au plus, 3 programmes par jour et par utilisateur, sans prix), puis Se déplacer |
| « quand partir à X », « climat », *best time to visit* | Quand partir |
| « c'est cher X ? », « quel budget », *is X expensive* | Budget |
| « où dormir / loger », *where to stay* | Dormir, Quartiers |
| « où manger », « spécialités », *where to eat* | Manger |
| « comment se déplacer », « transports », *getting around* | Se déplacer |
| « X avec enfants », « en famille », *with kids* | Incontournables, avec un avertissement : les sources ne disent pas ce qui convient aux enfants |
| « sécurité », « visa », « vaccins », *is X safe* | Sécurité et formalités |
| « monnaie », « langue », « fuseau horaire » | Infos pratiques |
| nom de ville seul (« Lisbonne ») | Présentation, Incontournables |

Réponses honnêtes :

- rubrique absente : « Aucune source de la fiche ne parle de… : je n'ai pas de
  réponse précise » ;
- ville sans fiche : « Je n'ai pas encore de Fiche GlobeLink pour X : je n'ai
  donc pas de réponse précise », suivi des résultats de recherche ;
- question non reconnue : « Je n'ai pas de réponse précise à cette question »,
  suivi des résultats de recherche ;
- question sans ville : on demande la ville. Pour un visa sans ville, seuls les
  liens officiels sont donnés.

Questions mal formulées : une ville mal orthographiée est corrigée prudemment
(« lisbone » → Lisbonne, une faute pour 6 à 7 lettres, deux à partir de 8). Une
ville hors dictionnaire est reconnue en tête de phrase (« Avignon en 3 jours »).
Les mots de la question (« quand », « partir », « jours »…) ne sont pas cherchés
dans le texte des fiches.

Ces réponses sont actives dans la recherche gratuite (`/ai-trip`) et
`/api/chat`. GlobeLink+ n'est pas modifié.

### 5. L'affichage

- Page publique **`/villes/<ville>`** (`src/routes/villes.$slug.tsx`) :
  rubriques, photos libres avec leur crédit, sources et licences, date de mise
  à jour, lien **« Signaler une erreur »** vers le formulaire de support
  existant (Paramètres > Aide), objet prérempli.
- Bouton **« Fiche GlobeLink · Ville »** affiché seulement si une fiche est
  publiée : réponses de la Recherche GlobeLink, page destination (Explorer),
  en-tête d'un voyage du carnet.
- Administration > Catalogue web > **Fiches villes** : activation, quota,
  « Générer maintenant », liste des fiches, masquage d'une fiche.

## Sources et licences

| Source | Licence | Ce qui est affiché |
|---|---|---|
| Wikivoyage | CC BY-SA 4.0 | « Contributeurs Wikivoyage », lien vers la page, lien vers l'historique des auteurs, date du relevé. Le texte est résumé : **la fiche dérivée reste sous CC BY-SA 4.0**, ce qui est indiqué sur la fiche. |
| OpenStreetMap | ODbL 1.0 | « Contributeurs OpenStreetMap », lien vers l'objet. |
| Wikidata | CC0 1.0 | lien vers l'élément (Q…). |
| Wikimedia Commons (photos) | licence de chaque fichier (CC BY, CC BY-SA, CC0, domaine public) | auteur et licence sous chaque photo, comme ailleurs dans GlobeLink. |
| DATAtourisme (si la PR « photos d'activités » est fusionnée et la source activée) | Licence Ouverte 2.0 | éditeur de la fiche. |
| Sites officiels (sécurité) | liens seulement | lien et description, aucun texte copié. |

Les lieux d'autres fournisseurs (anciennes API) ne sont pas repris dans les
fiches.

## Horaire des tâches

| Heure (UTC) | Tâche |
|---|---|
| 04:15 | catalogue OpenStreetMap |
| 04:45 | photos |
| 05:25 | sources ouvertes (Wikivoyage, Wikidata) |
| **05:55** | **fiches villes** (`globelink-daily-city-sheets`) |
| 06:45, 13:45, 20:45 | photos supplémentaires (PR « photos d'activités », si installée) |

05:55 laisse 30 minutes aux sources ouvertes pour finir, et passe avant 06:45.

## Installation sur le Raspberry

Toutes les commandes se lancent **sur le Raspberry**. Rien ne change tant que
vous ne les lancez pas. Les fiches sont **désactivées par défaut** : sans
`--city-sheets`, aucune tâche n'est planifiée.

### 1. Récupérer le code

Après fusion de la pull request dans `main` (avec votre accord) :

```bash
cd ~/globelink && git fetch origin main && git checkout main && git pull --ff-only
```

Pour essayer avant la fusion, utilisez `feature/fiches-villes` à la place de
`main`.

### 2. Sauvegarder avant la migration

Le script fait sa propre sauvegarde complète du schéma public
(`/var/backups/globelink-catalog/AAAAMMJJ-HHMMSS/public-full.dump`). Une copie
manuelle hors du Raspberry reste recommandée. Remplacez `NOM_CONTENEUR_DB` par
le conteneur `supabase/postgres` (`docker ps`) :

```bash
sudo docker exec -u postgres NOM_CONTENEUR_DB pg_dump -U postgres -d postgres -Fc -f /tmp/globelink-avant-fiches-villes.dump
```

```bash
sudo docker cp NOM_CONTENEUR_DB:/tmp/globelink-avant-fiches-villes.dump ~/globelink-avant-fiches-villes.dump
```

Copiez ce fichier sur un autre support (disque externe, ordinateur).

### 3. Vérifier puis installer

Inspection sans modification :

```bash
sudo python3 scripts/setup-catalog-selfhost.py --public-url https://raspberrypi.tailaa3fb6.ts.net --check-only
```

Installation des fiches villes :

```bash
sudo python3 scripts/setup-catalog-selfhost.py --public-url https://raspberrypi.tailaa3fb6.ts.net --city-sheets
```

`--city-sheets` implique `--zero-cost`. Le script :

1. sauvegarde les fonctions et le schéma public complet ;
2. copie les fonctions (sans les tests) ;
3. applique dans **une seule transaction** les migrations du catalogue, celles
   de « zéro coût », puis `20261229120000_city_sheets.sql` et
   `20261230120000_free_search_plan_quota.sql` (limite du programme gratuit
   « X en N jours » : 3 par jour et par utilisateur). Les deux sont idempotentes ;
4. planifie la tâche de 05:55 et active les fiches ;
5. redémarre le conteneur des fonctions ;
6. lance un premier passage (non bloquant) et affiche le nombre de fiches
   publiées.

Les nouvelles rubriques Wikivoyage (introduction, climat…) arrivent avec le
passage des sources ouvertes de 05:25 : les fiches s'enrichissent donc au fil
des nuits, au rythme de la rotation des zones.

Le script peut être combiné avec les options de la PR « photos d'activités »
(`--photos`, `--datatourisme-key`) une fois celle-ci fusionnée.

### 4. Vérifier

Dans Administration > Catalogue web > Fiches villes : statut du dernier
passage, nombre de fiches publiées, lien « Voir ». Ou en SQL :

```bash
sudo docker exec -u postgres NOM_CONTENEUR_DB psql -U postgres -d postgres -c "select city, lang, published, array_length(sections, 1) as rubriques, generated_at from public.catalog_city_sheets order by city, lang;"
```

## Annuler

Arrêt simple, sans rien supprimer : décochez « Passage nocturne activé » dans
l'administration (la tâche ne fait alors plus rien), ou masquez une fiche
précise.

Annulation complète. D'abord la limite du programme gratuit (le compteur
revient à sa définition précédente ; les lignes déjà comptées restent) :

```bash
sudo docker exec -i -u postgres NOM_CONTENEUR_DB psql -v ON_ERROR_STOP=1 -U postgres -d postgres < supabase/rollback/20261230120000_free_search_plan_quota.down.sql
```

Puis les fiches villes :

```bash
sudo docker exec -i -u postgres NOM_CONTENEUR_DB psql -v ON_ERROR_STOP=1 -U postgres -d postgres < supabase/rollback/20261229120000_city_sheets.down.sql
```

Elle retire la tâche de 05:55, les tables `catalog_city_sheets` et
`catalog_city_sheet_settings`, les fonctions ajoutées et les passages
`city-sheets` du journal. Elle supprime aussi les rubriques Wikivoyage ajoutées
(introduction, climat…) et remet `get_area_guide` et les contraintes dans leur
état précédent. Comptes, publications et fiches du catalogue ne sont pas
touchés. Sans la migration, le collecteur ignore les nouvelles rubriques sans
bloquer « Aller » et « Circuler », et la recherche répond comme avant.

## Tests et contrôles

- `supabase/functions/sync-travel-catalog/city-sheets.test.ts` : rubrique
  absente non affichée, crédits présents, aucun chiffre inventé, prix datés,
  photo libre en priorité, une langue par fiche, fiche vide non publiée.
- `city-sheets-run.test.ts` : régénération **seulement** si les données
  changent, quota, homonymes, journal des erreurs.
- `src/lib/city-sheets/questions.test.ts` : liste de questions réelles (bien
  reconnues, mal formulées, ville inconnue, intention inconnue) et réponses.
- `src/components/city-sheets/CitySheetView.test.tsx` : page (rubriques,
  crédits, date, « Signaler une erreur »).
- Migration et annulation exécutées deux fois sur un PostgreSQL 16 local ;
  génération réelle sur des données Wikivoyage/Wikidata collectées.

## Limites connues

- **Fiches anglaises** : rarement publiées. Les grandes villes ont surtout des
  pages de quartier en anglais, que le collecteur ne parcourt pas ; une fiche
  anglaise sans texte reste non publiée et la page affiche la fiche française.
- **Texte Wikivoyage** : quelques phrases gardent des traces de modèles wiki
  retirés (« desservies par le : »). Le texte est repris tel quel, sans
  réécriture.
- **Prix** : souvent anciens (relevés de 2018 pour Lisbonne). La date est
  toujours affichée.
- **« Quand partir »** : n'existe que si la page Wikivoyage a une sous-section
  climat (absente pour Lisbonne en français, par exemple).
- **Enfants** : aucune source ouverte ne dit quels lieux conviennent aux
  enfants ; la réponse le dit et écarte seulement bars et boîtes de nuit.
- **Compréhension** : par règles. Les tournures inhabituelles reçoivent la
  réponse honnête « pas de réponse précise » avec les résultats de recherche.
  La correction d'orthographe ne couvre que les villes du dictionnaire.
- **Couverture** : une zone n'a de fiche que si elle est surveillée dans
  Administration > Catalogue web. Le rythme de rafraîchissement suit la
  rotation des sources ouvertes (voir `docs/zero-cost-search.md`).
- **Identifiants Wikidata** : parfois approximatifs (Lyon a reçu un élément
  sans page Wikivoyage anglaise lors des tests ; Bali correspond à la page
  « Ubud »).
- **Programme « X en N jours »** : gratuit mais limité à 3 jours et à 3 programmes
  par jour et par utilisateur (compteur `reserve_free_ai_usage`, fonctionnalité
  `search_plan`, migration 20261230120000 ; modifiable dans cette migration et
  dans `SEARCH_PLAN_MAX_DAYS`). Dates
  d'exemple à partir du lendemain, sans prix. Le programme complet, calé sur le
  carnet, reste dans GlobeLink+.
