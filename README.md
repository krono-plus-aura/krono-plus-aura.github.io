# Surclassement KRONO +

Application interne de calcul du surclassement TER de la 2de vers la 1re classe
en Auvergne-Rhône-Alpes : Lyon Part-Dieu ↔ Genève en 2026, huit lignes à partir
du 1er janvier 2027.

Site public : <https://krono-plus-aura.github.io>

L’application est statique, gratuite et publiée automatiquement par GitHub
Pages depuis la branche `main`. Elle reste utilisable hors connexion après une
première ouverture avec Internet.

## Version de référence

Cette version reprend à l’identique l’application finale validée :

- 9 gares, plus Lyon Perrache, assimilée à Lyon Part-Dieu (mêmes prix) ;
- 36 relations directes, valables dans les deux sens ;
- 19 profils tarifaires : 12 adultes et 7 enfants ;
- 684 couples relation/profil ;
- 1 368 montants de classe, enregistrés en centimes ;
- calcul automatique du surclassement : prix 1re − prix 2de.

La base active porte la version tarifaire `2026-09-02`.

Ces nombres décrivent l'état actuel : ils ne sont plus figés dans les contrôles.
Une hausse de prix ou une nouvelle campagne tarifaire passent la chaîne de
publication sans intervention technique. L'ajout ou le retrait d'une gare ou
d'un profil demande en revanche une intervention technique.

Lyon Perrache n'est pas dans le classeur Excel : `stationAliases` dans
`public/tarifs-base.json` la place juste avant Lyon Part-Dieu sur la ligne et
lui applique tous les prix de Lyon Part-Dieu. L'import Excel conserve cette
déclaration. Un trajet entre Perrache et Part-Dieu n'existe pas : chacune est
grisée quand l'autre est déjà choisie.

## Huit lignes à partir du 1er janvier 2027

Le bloc `next` de `public/tarifs-base.json` contient les huit lignes, les prix
et les noms de cartes 2027. L'appli le prend toute seule le 1er janvier 2027 à
minuit ; avant, rien ne change à l'écran.

- L'agent choisit sa ligne à chaque ouverture (la dernière utilisée est
  entourée), puis retrouve l'écran habituel. `public/assets/lignes.js` porte ces règles.
- `gestion-tarifs/lignes-2027.json` liste les lignes et leurs gares ;
  `gestion-tarifs/Base_tarifaire_KRONO_plus_2027.xlsx` porte leurs prix.
- Un même trajet a le même prix sur toutes les lignes. Une carte sans prix sur
  une ligne y est cachée.
- Tant que la campagne 2027 est prévue, le classeur en cours garde l'année 2026.
  En janvier, le classeur 2027 prendra sa place, sous le même nom : les guides de
  mise à jour décrivent ce classeur.

## Règles absolues

- `public/tarifs-base.json` est l’unique source des tarifs de l’application.
- Aucun tarif manquant ne doit être calculé, déduit, arrondi ou inventé.
- Les deux montants d’une ligne sont toujours recopiés tels qu’ils ont été
  vérifiés : `[prix 2de, prix 1re]`.
- Les montants sont exprimés en centimes : `1240` signifie 12,40 €.
- Le surclassement n’est jamais enregistré dans la base ; l’application le
  calcule automatiquement.
- Le rendu visuel et le comportement de la PWA sont figés, sauf demande
  explicite du propriétaire.

## Organisation du dépôt

| Fichier ou dossier | Rôle |
| --- | --- |
| `public/app.html` | Application des contrôleurs (version film) : interface, calculs, compteur et film du trajet. Les tarifs y sont recopiés automatiquement. |
| `public/assets/` | Film du trajet (720p et Full HD, l'appareil n'en télécharge qu'un), suivi du panneau de gare, police Geist, icônes et captures d'installation. |
| `public/index.html` | Ouvre automatiquement le simulateur depuis l’adresse principale. |
| `public/tarifs-base.json` | Source unique des gares, profils et prix. |
| `public/tarifs.html` | Tableau de contrôle de la base, non lié depuis le simulateur. |
| `public/tarifs-secours.css` | Fichier de secours généré automatiquement. Ne pas modifier manuellement. |
| `public/sw.js` | Mise en cache et fonctionnement hors connexion. Fichier généré : ne pas modifier à la main. |
| `scripts/sw-modele.js` | Modèle du service hors ligne, à partir duquel `public/sw.js` est généré. |
| `public/manifest.webmanifest` | Installation sur l’écran d’accueil et identité de la PWA. L'identifiant et l'adresse d'ouverture (`/app.html`) ne doivent jamais changer. |
| `public/*.png`, `public/*.svg`, `public/*.webp` | Logos, icônes et visuels de l’application. |
| `public/apercu-lien.jpg` | Image affichée quand le lien de l'appli est partagé (WhatsApp, Teams, SMS). |
| `scripts/sync-app-from-tariff-base.mjs` | Synchronise le cache et les fichiers générés avec la base tarifaire. |
| `scripts/verify-app-data.mjs` | Vérifie l’intégralité de la matrice tarifaire et les règles de sécurité. |
| `scripts/import-tarifs-excel.py` | Recopie et contrôle les prix de l'Excel sans calcul ni arrondi. |
| `tests/import-tarifs-excel.test.mjs` | Vérifie que le classeur Excel reproduit exactement la base publiée. |
| `tests/audit-recommendations.test.mjs` | Contrôle le rendu attendu, les profils, GitHub Pages et le mode hors connexion. |
| `.github/workflows/publication.yml` | Lance les contrôles puis publie `public/` sur GitHub Pages. |
| `.github/workflows/mise-a-jour-tarifs.yml` | Contrôle l'Excel, génère la base et publie les tarifs automatiquement. |
| `gestion-tarifs/Base_tarifaire_KRONO_plus.xlsx` | Seul fichier à remplacer lors d'une mise à jour tarifaire courante. |
| `gestion-tarifs/RELEVE_SNCF_CONNECT_ET_TER_AURA_2026-09-02.csv` | Relevé direct consolidé des 684 lignes, conservé pour traçabilité. |
| `docs/Guide_utilisateur_GitHub_Pages.md` | Guide de l'agent en texte : installer, calculer, sans réseau, en cas de souci. |
| `docs/Guide_mise_a_jour_tarifs.md` | Procédure illustrée, pas à pas, pour modifier l'Excel et le déposer sur GitHub. |
| `docs/Guide_agents_KRONO_plus_telephone.pdf` | Guide illustré à envoyer aux agents, à lire sur le téléphone. |
| `docs/Guide_agents_KRONO_plus_A4.pdf` | Le même guide en A4, à imprimer, avec le QR code de l'appli. |
| `docs/Guide_mise_a_jour_tarifs_KRONO_plus.pdf` | Guide illustré de mise à jour des tarifs : Excel, dépôt GitHub, voyant, messages de blocage et vérification. |

## Version film (octobre 2026)

La version film remplace l'ancien simulateur à la même adresse
(`/app.html`), avec la même identité d'application installée : les agents
n'ont rien à réinstaller.

- Première ouverture après la publication : l'ancienne version s'affiche encore
  et la nouvelle se télécharge en arrière-plan.
- Ouverture suivante : la nouvelle version s'affiche, l'ancien cache est effacé
  et le film se télécharge une fois (environ 6 Mo sur Android, 11 Mo sur iPhone).
- Ensuite, tout fonctionne hors connexion, film compris. Les mises à jour
  suivantes s'installent pendant l'ouverture (K+) ou quand l'appli passe en
  arrière-plan, jamais pendant un calcul.
- Une mise à jour interrompue par le réseau ne s'installe pas : l'ancienne
  version reste en place, complète, et la mise à jour est retentée à
  l'ouverture suivante.
- Un film remplacé sur le site est retéléchargé une fois ; un film inchangé
  n'est jamais retéléchargé.
- Sur iPhone, l'icône et le nom sous l'icône restent ceux de l'installation
  d'origine tant que l'agent ne réinstalle pas l'application.

Les anciens visuels (`agc-aura-*`, `og.png`, `*.svg`, `tarifs-secours.css`)
restent publiés pour cette première mise en ligne : l'ancienne version encore
ouverte au moment du changement peut en avoir besoin. Ils pourront être retirés
lors d'une mise à jour ultérieure.

## Séparation entre utilisation et maintenance

Les contrôleurs utilisent uniquement le site public. La modification des tarifs
se fait dans le dépôt GitHub et nécessite un compte disposant d’un accès en
écriture. Le simulateur ne contient aucun bouton public permettant de modifier
la base.

Hamza et son responsable doivent chacun utiliser leur propre compte GitHub. Il
ne faut jamais partager un mot de passe.

## Mise à jour rapide des tarifs

> Le guide PDF décrit le classeur 2027 à huit lignes. Hamza prévient quand ce classeur
> est en place sur GitHub : ne déposez rien avant.

1. Ouvrir `gestion-tarifs/Base_tarifaire_KRONO_plus.xlsx`.
2. Modifier uniquement les colonnes **Prix 2de (€)** et **Prix 1re (€)**.
3. Enregistrer le fichier sans changer son nom.
4. Remplacer cet Excel dans le dossier `gestion-tarifs` sur GitHub, puis cliquer
   sur **Commit changes**.
5. Attendre le voyant vert dans **Actions**.

Si le voyant est rouge, le message en tête de l'exécution indique la cellule en
cause et la correction à faire. Un prix qui varie de plus de 60 % se confirme
en écrivant **OUI** dans la cellule B13 de la feuille **Résumé**, à vider avant
la mise à jour suivante. Un prix au-dessus de 150 € est toujours refusé.

GitHub contrôle toutes les lignes et tous les montants du classeur, génère le
JSON et le cache hors connexion, puis publie le site. Il n'y a aucun JSON à
modifier, aucune IA à utiliser et aucune commande à saisir.

La cellule **Version des données** de la feuille **Résumé** doit rester saisie
en texte, au format `AAAA-MM-JJ`. Une nouvelle campagne tarifaire se prépare à
part, avec `--campagne-suivante` : la cellule **Année tarifaire** ne se change
pas à la main.

Le guide détaillé `docs/Guide_mise_a_jour_tarifs.md`, également fourni en PDF
illustré (`docs/Guide_mise_a_jour_tarifs_KRONO_plus.pdf`), décrit cette procédure.

## Prix lus sur une courbe tarifaire

Une courbe tarifaire donne, pour chaque distance, le prix 2de et
1re au plein tarif et pour chaque taux de réduction. C'est un **document
interne** : il reste sur le PC (par exemple `C:\kp\donnees-internes`) et
n'entre jamais dans ce dépôt public. L'outil refuse d'ailleurs de lire ou
d'écrire une courbe rangée dans le dépôt.

```text
python3 scripts/courbe-tarifaire.py lire-pdf --pdf <courbe.pdf> --sortie <hors dépôt>/courbe.csv
python3 scripts/courbe-tarifaire.py remplir-classeur --classeur <classeur de la campagne> \
    --courbe <hors dépôt>/courbe.csv --km <km tarifaires>.csv --sortie <classeur rempli>
```

- `lire-pdf` recopie la courbe et la contrôle : km sans trou, prix qui ne
  baissent jamais quand la distance augmente, réductions dans l'ordre,
  1re ≥ 2de.
- `remplir-classeur` recopie chaque prix tel quel, depuis la ligne des **km
  tarifaires** du trajet et la colonne de réduction du profil (correspondance
  validée par le propriétaire, dans `COLONNE_DU_PROFIL`). Le fichier des km
  contient soit `gare;km` (distance depuis le départ de la ligne), soit
  `départ;arrivée;km`.
- Les Familles Nombreuses ne suivent pas la courbe : l'outil laisse leurs cases
  vides. Elles sont remplies à part, depuis le barème national publié dans les
  conditions de vente TER. Une ligne sans ces prix cache ces cartes dans l'appli.

## Contrôles locaux facultatifs

Pour un développeur disposant de Node.js 22 ou supérieur :

```text
npm test
```

Cette commande régénère les fichiers dérivés, contrôle toutes les relations et
tous les profils, puis simule une coupure réseau pour vérifier le cache hors
connexion.

## Ce qui protège les tarifs

Aucun prix n'est recopié en dur dans les contrôles : ils changeraient à chaque
campagne et bloqueraient la publication. La protection repose sur trois
mécanismes qui, eux, ne périment pas :

1. `tests/import-tarifs-excel.test.mjs` vérifie que le classeur Excel reproduit
   **exactement** `public/tarifs-base.json`. Une valeur modifiée directement
   dans le JSON, sans relevé correspondant dans le classeur, fait échouer la
   publication — et cela couvre la totalité des lignes, pas un échantillon.
2. `scripts/verify-app-data.mjs` applique à chaque ligne les invariants
   tarifaires : montants entiers en centimes, plancher de 1,20 €, maximum de
   150 €, prix 1re supérieur ou égal au prix 2de, tous les profils présents sur
   toutes les relations, symétrie des deux sens.
3. `scripts/import-tarifs-excel.py` refuse tout prix vide, en double, négatif,
   inversé ou comportant plus de deux décimales — donc tout prix issu d'un
   calcul, d'un pourcentage ou d'un arrondi. Contre les fautes de frappe
   (virgule déplacée, zéro en trop ou en moins), il refuse aussi tout prix
   supérieur à 150 €, sans exception, et tout prix qui varie de plus de 60 %
   par rapport au prix en ligne sans confirmation **OUI** en cellule B13 de la
   feuille **Résumé**. Un OUI resté d'une mise à jour précédente est refusé.

## Retour à la version précédente

L’historique Git est conservé. En cas de problème, revenir au dernier commit
validé depuis l’interface GitHub, puis attendre la nouvelle exécution verte de
l’onglet **Actions**. Ne jamais effacer l’historique du dépôt.

## Hébergement

GitHub Pages publie uniquement le dossier `public/`. Aucun serveur, abonnement,
offre payante ou carte bancaire n’est nécessaire.
## Contrôles automatiques

Les formules Excel sont refusées dans les prix, y compris lorsqu'Excel a
enregistré leur résultat numérique. Les années décimales et les dates
inexistantes sont également bloquées.

Les tests automatiques rejouent des campagnes de maintenance suivies d'une
relance identique, des saisies invalides (dont les fautes de frappe bloquées
par le maximum de 150 € et la limite de 60 %), la correspondance intégrale
Excel/JSON, et le service hors connexion dans toutes les situations réseau :
coupure pendant une mise à jour, page de connexion Wi-Fi, réseau lent ou en
panne. Ces vérifications portent sur le fonctionnement technique : elles ne
constituent pas un relevé commercial SNCF Connect.

## Renouvellement des tarifs sur les téléphones

L'application embarque les tarifs dans sa propre page, revalidée en ligne à
chaque ouverture : une seule ouverture avec Internet suffit pour recevoir une
mise à jour, qui reste ensuite disponible hors connexion. Le tableau de
contrôle (`tarifs.html`) lit un fichier distinct à chaque révision, par exemple
`tarifs-base-2026-09-02-r7.json`, généré automatiquement à chaque mise à jour
tarifaire.
