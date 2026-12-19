# Mettre à jour les tarifs - guide pas à pas

> Le guide illustré se trouve dans ce dossier :
> `Guide_mise_a_jour_tarifs_KRONO_plus.pdf`.

Cette procédure se fait sur **ordinateur**. Vous modifiez un seul fichier Excel,
puis GitHub contrôle et publie automatiquement.

> Ce guide vaut pour le **classeur 2027**, avec les 8 lignes et sa colonne
> **Ligne**. Hamza vous prévient quand ce classeur est en place sur GitHub : ne
> déposez rien avant.

## Avant de commencer

Préparez :

- la source officielle contenant les nouveaux prix ;
- un ordinateur avec Excel et un navigateur ;
- votre compte GitHub autorisé à modifier le dépôt.

Règle absolue : ne calculez, n'arrondissez, ne déduisez et n'inventez aucun
tarif. Si une information manque ou paraît douteuse, arrêtez la mise à jour.

## Étape 1 - ouvrir le dépôt

1. Ouvrez le dépôt officiel :
   <https://github.com/krono-plus-aura/krono-plus-aura.github.io>.
2. Connectez-vous à GitHub si nécessaire.
3. Vérifiez que la branche affichée en haut à gauche est **main**.
4. Cliquez sur le dossier **gestion-tarifs**.

![Dossier gestion-tarifs dans le dépôt GitHub](images/github-depot.jpg)

## Étape 2 - télécharger le bon fichier Excel

1. Dans **gestion-tarifs**, cliquez sur
   **Base_tarifaire_KRONO_plus.xlsx**.
2. Cliquez sur l'icône de téléchargement : flèche vers le bas.
3. Si l'icône n'apparaît pas, cliquez sur **View raw**.
4. Ouvrez le fichier téléchargé dans Excel.

Lien direct :
<https://github.com/krono-plus-aura/krono-plus-aura.github.io/blob/main/gestion-tarifs/Base_tarifaire_KRONO_plus.xlsx>

![Bouton de téléchargement du fichier Excel](images/github-fichier-excel.jpg)

Ne partez pas d'un ancien fichier reçu par e-mail. Le fichier présent dans
GitHub contient la structure attendue.

## Étape 3 - repérer la bonne ligne dans Excel

1. En bas d'Excel, cliquez sur la feuille **Tarifs**.
2. Repérez la bonne case avec les colonnes **Ligne**, **Départ**, **Arrivée**,
   **Voyageur** et **Profil / carte**.

![La feuille Tarifs du classeur 2027](images/excel-tarifs-2027.png)

## Étape 4 - modifier uniquement les deux prix

Modifiez seulement les cellules jaunes des colonnes :

- **Prix 2de (€)** ;
- **Prix 1re (€)**.

Recopiez exactement les deux montants lus sur la source officielle. Ne touchez
pas aux lignes, gares, profils, identifiants, clés, sources ou autres colonnes.
N'ajoutez et ne supprimez aucune ligne.

Trois choses à savoir :

- **Même trajet, même prix.** Un trajet présent sur plusieurs lignes porte le
  même prix partout. Exemple : Lyon Part-Dieu - Ambérieu-en-Bugey est sur les
  lignes de Genève, d'Annecy et de Chambéry via Aix-les-Bains. Corrigez-le partout.
- **Carte sans prix.** Laissez ses cases vides sur toute la ligne TER : l'appli
  cache la carte sur cette ligne. Ne la remplissez jamais à moitié.
- **Lyon Perrache** n'est pas dans le classeur : l'appli lui applique
  automatiquement les prix de Lyon Part-Dieu.

Enregistrez en conservant exactement ce nom :
`Base_tarifaire_KRONO_plus.xlsx`.

Fermez ensuite Excel.

## Étape 5 - déposer le fichier sur GitHub

1. Revenez dans le dossier **gestion-tarifs** du dépôt.
2. Cliquez sur **Add file**, puis **Upload files**.
3. Sélectionnez l'Excel que vous venez d'enregistrer.
4. Vérifiez que GitHub affiche exactement
   `Base_tarifaire_KRONO_plus.xlsx` comme fichier remplacé.
5. Dans **Commit message**, écrivez :
   `Mettre à jour les tarifs du JJ/MM/AAAA`.
6. Choisissez le commit direct sur **main** si GitHub vous le demande.
7. Cliquez sur le bouton vert **Commit changes**.

![Repères pour déposer l'Excel sur GitHub](images/mise-a-jour-github.svg)

Si **Add file** n'apparaît pas, vérifiez que vous êtes connecté avec le compte
invité comme collaborateur. Ne partagez jamais un mot de passe.

## Étape 6 - attendre le voyant vert

1. Cliquez sur l'onglet **Actions** en haut du dépôt.
2. Ouvrez **Mettre à jour les tarifs depuis Excel**.
3. Attendez la fin de l'exécution.

![Contrôle de la mise à jour dans GitHub Actions](images/github-actions.jpg)

- **Vert** : la publication est terminée.
- **Jaune** : le travail est en cours. Attendez sans redéposer le fichier.
- **Rouge** : rien de nouveau n'est publié et l'ancienne version reste en
  ligne. Ouvrez l'exécution : le message commence par **MISE À JOUR BLOQUÉE**
  et indique la cellule exacte en cause. Les cas les plus courants sont repris
  ci-dessous. Si le message ne correspond à aucun d'eux, faites une capture et
  transmettez-la à Hamza.

### Messages de blocage et solution

| Message | Ce qu'il faut corriger dans le classeur |
| --- | --- |
| Même trajet, prix différents | Le même trajet n'a pas le même prix sur deux lignes TER. Mettez le même prix aux deux lignes Excel indiquées. |
| Un seul des deux prix est rempli | Remplissez le prix 2de **et** le prix 1re, ou laissez les deux vides. |
| La carte … n'est remplie que sur … trajets | Remplissez la carte sur tous les trajets de la ligne TER, ou sur aucun. |
| Plein tarif sous le minimum de la grille | Le prix « 1 voyage » est trop bas. Revérifiez le relevé. |
| Tarif inférieur au plancher de 1,20 € | Aucun billet ne descend sous 1,20 €. Revérifiez le relevé. |
| Tarif supérieur au maximum de 150,00 € | Une virgule est mal placée ou un zéro est en trop. Corrigez le prix. |
| Variation de plus de 60 % par rapport au prix en ligne | Le message liste les prix concernés. S'il s'agit d'une faute, corrigez-les. S'ils sont justes, écrivez **OUI** dans la cellule **B13** de la feuille **Résumé**, puis déposez de nouveau le classeur. |
| La cellule B13 … contient encore OUI | Le OUI de la mise à jour précédente est resté. Videz la cellule B13, puis déposez de nouveau le classeur. |
| Le prix 1re est inférieur au prix 2de | Les deux colonnes ont probablement été inversées. |
| Tarif avec plus de deux décimales | Le prix vient d'un calcul ou d'un pourcentage. Saisissez le prix relevé tel quel, par exemple 12,40. |
| Doublon ligne … | La même relation et le même profil apparaissent deux fois. |
| Structure Excel non conforme | Une ligne a été ajoutée ou supprimée. Ne changez jamais le nombre de lignes ni les colonnes. |
| La cellule « Version des données » doit contenir une date … | Voir l'encadré sur la feuille **Résumé** ci-dessous. |
| Ce classeur est plus ancien que les tarifs en ligne | Un ancien fichier a été déposé. Reprenez le classeur à jour sur GitHub, puis refaites vos modifications. |


GitHub contrôle toutes les lignes et tous les montants du classeur, les
doublons, les cases vides, le minimum de 1,20 €, le maximum de 150 €, les
variations de plus de 60 %, l'ordre 2de/1re et le mode hors connexion. Il ne
crée aucun tarif.

## La feuille Résumé du classeur

Quatre cellules seulement y ont un effet.

- **Année tarifaire** (cellule B5). N'y touchez pas. Les tarifs de l'année
  suivante se préparent à part, avec Hamza.
- **Version des données** (cellule B6). Indiquez la date de votre relevé, au
  format `2027-01-15`. **Saisissez-la en texte**, jamais avec le format Date
  d'Excel : si Excel la transforme en date, l'outil sait la rattraper, mais le
  plus sûr reste de mettre la cellule au format Texte avant de taper.
- **Révision technique** (cellule B7). Purement informative. Elle est
  recalculée automatiquement à chaque publication : ne la modifiez pas, et ne
  vous inquiétez pas si elle ne correspond plus au rapport.
- **Grosse variation vérifiée** (cellule B13). Laissez-la vide. Écrivez **OUI**
  seulement quand GitHub a bloqué une variation de plus de 60 % et que vous
  avez vérifié que le prix est juste. Videz-la avant la mise à jour suivante.
  Elle ne débloque jamais un prix au-dessus de 150 €.

Le rapport affiché à la fin de l'exécution indique toujours l'année, la version
et la révision réellement publiées.

## Après le voyant vert

1. Ouvrez KRONO+ avec Internet : les nouveaux prix s'affichent tout de suite.
2. Faites le calcul d'au moins un trajet modifié.
3. Les téléphones des agents reçoivent les nouveaux prix à leur prochaine
   ouverture avec Internet.
