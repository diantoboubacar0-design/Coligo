# ColiGo

Prototype web statique ColiGo (landing marketplace style Alibaba + console admin dashboard) basé sur les aperçus Phase 1D.

## Contenu
- `index.html` : accueil public (marketplace, livraison négociée, espaces, confiance)
- `boutiques/index.html` : vitrine liste boutiques
- `restaurants/index.html` : vitrine liste restaurants
- `admin/index.html` : dashboard administration
- `assets/` : styles

## Principes respectés
- Prix livraison = **Proposition — négociable**, accord explicite des deux côtés
- Commission **[config]** (frais de livraison uniquement)
- Orange Money **prévu, non actif**
- Aucune donnée inventée présentée comme réelle (placeholders `—` / `[ ]`)
- Statuts/horaires/avis affichés uniquement si données réelles

## Déploiement
Site statique, aucun build. Servir le dossier `coligo/` (Nginx/Apache/GitHub Pages).
