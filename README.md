# 🎬 BiblioCiné

Gestionnaire personnel de films : liste à regarder, disponibilités streaming en
France (TMDB Watch Providers), historique de visionnage, classement personnel,
import de listes et PWA installable sur iPhone/Android.

Toutes les données personnelles restent dans le **localStorage** de votre
navigateur : aucun serveur, aucune base de données, coût zéro.

## 1. Installer et tester en local

1. Installez [Node.js LTS](https://nodejs.org) si nécessaire.
2. Dans ce dossier :
   ```bash
   npm install
   npm run dev
   ```
3. Ouvrez http://localhost:5173 et collez votre clé API TMDB (v3) à l'écran de
   bienvenue. Elle reste stockée dans votre navigateur.

## 2. Publier gratuitement sur GitHub Pages

1. Créez un dépôt GitHub public nommé `bibliocine` (sans README initial).
2. Dans le dossier du projet :
   ```bash
   git init
   git add .
   git commit -m "BiblioCiné v1"
   git branch -M main
   git remote add origin https://github.com/VOTRE-PSEUDO/bibliocine.git
   git push -u origin main
   ```
3. Sur GitHub : **Settings → Pages → Source : GitHub Actions**.
4. Le workflow `.github/workflows/deploy.yml` construit et publie l'app à chaque
   `git push` sur `main`. Votre URL : `https://VOTRE-PSEUDO.github.io/bibliocine/`

L'URL est en HTTPS : condition requise pour l'installation PWA.

## 3. Installer sur iPhone

1. Ouvrez l'URL publiée dans **Safari**.
2. Bouton **Partager → Sur l'écran d'accueil**.
3. L'app s'ouvre en plein écran (mode standalone), sans barre d'adresse.

## 4. Mettre à jour l'application

Modifiez le code, puis :

```bash
git add . && git commit -m "Mise à jour" && git push
```

Pensez à incrémenter `CACHE = "bibliocine-vN"` dans `public/sw.js` pour que le
cache du navigateur se rafraîchisse chez vous.

## Notes

- Les fonctionnalités TMDB nécessitent une connexion Internet ; l'app ne
  prétend pas fonctionner hors ligne pour ces données.
- Déclarez l'URL publiée dans themoviedb.org → Paramètres → API (champ
  « Application URL »).
- « This product uses the TMDB API but is not endorsed or certified by TMDB. »
