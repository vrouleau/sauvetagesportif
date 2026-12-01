# SauvetageMeet — Flux de travail plage

## Vue d'ensemble

SauvetageMeet gère les épreuves de sauvetage sportif en **plage (classées)** où les athlètes sont classés par position (1er, 2e, 3e…) plutôt que chronométrés. Ce guide couvre les différences avec le mode piscine et le flux complet d'une compétition plage.

---

## Différences clés avec le mode piscine

| Aspect | Piscine | Plage |
|--------|---------|-------|
| Résultats | Temps en M:SS.CC | Position (1er, 2e, 3e…) |
| Couloirs | Assignation centre-extérieur | Pas de couloirs (numérotation séquentielle) |
| Séries | Selon le nombre de couloirs | **Une seule série par épreuve** (les éliminatoires se font sur la plage) |
| Places | Nombre de couloirs de la session | Max inscriptions de l'épreuve (`maxentries`, défaut 16) = positions 1 à N |
| Éliminatoires | Dans l'application | **Sur la plage** — seule la finale est saisie |
| Onglets Scanner/OCR | Visibles | **Masqués** |
| Meilleurs temps | Affichés | Non applicable |

---

## Démarrage

### Créer un meet plage

1. Menu Fichier → **Nouveau meet plage**
2. Confirmer le dialogue de création — ceci charge le gabarit plage avec les épreuves spécifiques (IDs 601-605)
3. La barre de titre affiche un badge **🏖 PLAGE** pour indiquer le mode plage

![Nouveau meet plage](assets/meet-pool-new-meet.png)

> **Attention** : Créer un nouveau meet supprime toutes les données existantes. Cette action est irréversible.

---

### Importer les inscriptions

1. Menu Fichier → **Importer un fichier LENEX…**
2. Sélectionner le fichier `.lxf` des inscriptions
3. Les athlètes et clubs sont importés
4. Aucun temps d'inscription n'est importé (les épreuves plage n'utilisent pas de temps)

![Importer inscriptions](assets/meet-pool-import-summary.png)

---

## Onglet Épreuves — Structure des épreuves plage

L'onglet épreuves fonctionne comme en mode piscine, mais les épreuves plage ont des caractéristiques différentes :

- Les épreuves utilisent des styles de nage spécifiques plage (IDs 601-605)
- Pas de distance en mètres — les épreuves sont basées sur l'activité (ex. : « Sprint plage », « Sauvetage planche »)
- Le nombre maximum d'inscriptions par série est défini par épreuve (`swimevent.maxentries`)

![Épreuves plage](assets/meet-beach-events.png)

---

## Onglets Inscriptions

L'inscription aux épreuves plage est simplifiée :

- **Inscriptions individuelles** — **case à cocher uniquement** — pas de temps d'inscription nécessaire
- Pas de meilleurs temps affichés (non applicable pour les épreuves classées)
- **Inscriptions relais** — l'assignation des relais fonctionne comme en mode piscine

![Inscription plage](assets/meet-beach-inscription.png)

---

## Onglet Séries — Une série par épreuve

Les éliminatoires plage se déroulent sur la plage, sans intervention de l'application : on ne saisit que les **résultats de la finale**.

### Générer les séries

1. Naviguer vers l'onglet **Séries**
2. Cliquer **Générer séries**
3. Chaque épreuve plage reçoit **une seule série** contenant tous les inscrits (finales A et B : positions 1-8 et 9-16) :
   - Le nombre de places est le **max inscriptions** de l'épreuve (16 par défaut)
   - S'il y a plus d'inscrits que de places, la série les contient tous : les lignes en trop sont en **orange** (voir *Présences*)
   - Pas d'assignation de couloirs (numérotation séquentielle comme placeholders)

![Générer séries plage](assets/meet-beach-generate-heats.png)

---

### Présences (marshalling)

Imprimer la fiche **Présences marshalling** (onglet Rapport) : une page par épreuve, une case à cocher par inscrit. Les athlètes cochent leur présence en arrivant.

Dans l'onglet Séries, l'en-tête de la série affiche **N / M places** (N = inscrits dans la série et encore en course, M = nombre de places). Tant que N dépasse M, ce compteur et les lignes en trop sont en **orange**.

- Athlète pas passé au marshalling → clic droit → **Retirer de la série** (il reste inscrit, mais n'est plus dans la série)
- Athlète passé au marshalling mais absent → statut **DNS**
- Athlète manquant ou à remettre → clic droit sur une ligne vide → **Ajouter** (recherche par nom, club ou **numéro de plage**)
- Remettre un DNS en course alors que la série est pleine est **refusé**
- Une série ne peut pas être validée tant que N dépasse M

---

### Visualiser les séries

La vue des séries pour les épreuves plage affiche :
- Liste des participants (numérotés séquentiellement, pas par couloir)
- Noms des athlètes et clubs
- Pas de colonne de temps d'inscription


---

### Saisir les positions

La saisie des positions a une interface spécialisée :

1. Sélectionner une épreuve et une série
2. Cliquer sur la cellule de position d'un athlète
3. La cellule **se pré-remplit avec la prochaine position disponible** (texte sélectionné pour modification)
4. Taper le numéro de position (1, 2, 3…) ou accepter la valeur pré-remplie
5. Appuyer sur **Entrée** pour confirmer

![Saisie de position](assets/meet-beach-position-entry.png)

#### Comportements spéciaux

- **Position en double** → les positions des deux athlètes sont **échangées** automatiquement
- **Prévention des trous** → impossible d'entrer une position supérieure au nombre total d'athlètes ayant déjà une position
- **Limite de places** → impossible d'entrer une position supérieure au max inscriptions de l'épreuve
- **Colonne de rang** masquée (la position EST le résultat)

---

## Finales

Les éliminatoires plage sont gérées sur la plage : l'application ne qualifie personne. Saisir directement les positions de la finale (1 à N, voir *Saisir les positions*). Les épreuves ne sont pas converties en éliminatoires + finale en mode plage.

---

## Ce qui est masqué en mode plage

Les fonctionnalités suivantes ne sont **pas disponibles** en mode plage :

- ❌ **Onglet Scanner** — pas de fiches chrono à numériser
- ❌ **Onglet Traitement** — pas d'OCR nécessaire
- ❌ **Impression des fiches chrono** — pas de chronomètres
- ❌ **Affichage des meilleurs temps** — les positions ne sont pas comparables entre compétitions
- ❌ **Champs de temps d'inscription** — pas de temps à saisir
- ❌ **Intégration Quantum** — pas de chronométrage électronique

---

## Onglet Rapport

L'onglet rapport fonctionne de la même façon mais affiche :
- Résultats par position (1er, 2e, 3e…) au lieu des temps
- Classement des épreuves combinées (points basés sur la position)
- Classement par club

Rapports propres à la plage :
- **Fiches positions** — une fiche par épreuve, positions 1 à N (inscrits + 4 lignes pour les retardataires, jamais plus que le max inscriptions) avec une case pour écrire le numéro de plage
- **Présences marshalling** — une page par épreuve, une case à cocher par inscrit (voir *Présences*)
- **Identifiants plage** — liste des numéros de plage

![Rapports plage](assets/meet-pool-reports.png)

---

## Sauvegarde

Identique au mode piscine :
- Menu Fichier → **Sauvegarder le meet (.smb)…** pour une sauvegarde complète
- Menu Fichier → **Synchronisation ↑** pour la synchro vers la base distante

---

## Référence rapide

| Action | Comment |
|--------|---------|
| Créer un nouveau meet plage | Fichier → Nouveau meet plage |
| Importer les inscriptions | Fichier → Importer un fichier LENEX |
| Générer les séries (aléatoire) | Onglet Séries → Générer séries |
| Saisir les positions | Onglet Séries → Cliquer cellule position → Taper le numéro |
| Échanger des positions | Entrer un numéro de position en double |
| Générer les finales | Onglet Finales → Générer finales |
| Sauvegarder le meet | Fichier → Sauvegarder le meet (.smb) |
| Identifier le mode plage | Chercher le badge 🏖 PLAGE dans la barre d'onglets |
