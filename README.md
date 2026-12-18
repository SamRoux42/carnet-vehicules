# Carnet véhicules

Appli web installable (PWA) de suivi d'entretien : Peugeot 306 et Kawasaki ER-6n.
Les données sont dans le Google Sheet « Carnet véhicules », les photos et PDF dans le dossier Drive « Carnet véhicules - documents » (créé par l'appli au premier envoi).

## Mise en ligne (GitHub Pages)
1. Dépose tous les fichiers de ce dossier à la racine du dépôt `carnet-vehicules`.
2. Sur GitHub : Settings > Pages > Source « Deploy from a branch », branche `main`, dossier `/ (root)`, Save.
3. L'appli est en ligne après une minute sur https://samroux42.github.io/carnet-vehicules/

## Installation sur le téléphone (Android)
Ouvre l'adresse dans Chrome, puis menu ⋮ > « Installer l'application ». Connecte-toi avec ton compte Google au premier lancement.

## Réglages
`config.js` : ID client Google, ID du Sheet, image de chaque véhicule (selon la colonne `id` de l'onglet Vehicules).

## Bon à savoir
- Hors connexion, tout est gardé sur l'appareil et envoyé au Sheet au retour du réseau (bouton de synchro en haut à droite).
- Supprimer un élément le marque « supprime » dans le Sheet sans effacer la ligne.
- Tu peux modifier le Sheet à la main : l'appli relit tout à chaque synchro. Une ligne ajoutée sans `id` en reçoit un automatiquement.
- Après une mise à jour du code, change `V` dans `sw.js` (ex. `carnet-v2`) pour que les téléphones prennent la nouvelle version.
