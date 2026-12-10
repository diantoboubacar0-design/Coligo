# ColiGo

Prototype web statique ColiGo (marketplace + espaces dédiés + parcours paiement Saspay sandbox) basé sur les aperçus Phase 1D.

## Contenu
- `index.html` : accueil public (marketplace, livraison négociée, espaces, confiance)
- `boutiques/index.html` : vitrine liste boutiques
- `restaurants/index.html` : vitrine liste restaurants
- `client/index.html` : espace client (demandes, négociation, suivi, paiement)
- `livreur/index.html` : espace livreur (missions, contre-propositions, revenus)
- `entreprise/index.html` : espace entreprise (expéditions centralisées)
- `espace-boutique/index.html` : gestion boutique
- `espace-restaurant/index.html` : gestion restaurant
- `admin/index.html` : administration (vérifications, utilisateurs, finance, audit, paiements)
- `paiement/` : parcours paiement Saspay sandbox + retours
- `assets/` : styles et scripts front
- `supabase/` : migrations et Edge Functions (Saspay + finance)

## Principes respectés
- Prix livraison = **Proposition — négociable**, accord explicite des deux côtés
- Commission ColiGo sur les **frais de livraison uniquement**, configurable et auditée
- Répartition des frais Saspay client/commerçant configurable (client + commerçant = 100 %)
- Aucune surcharge client inventée : les frais Saspay sont lus côté serveur, sinon `unknown_pending_saspay`
- Statut payé uniquement après vérification serveur (`SUCCESS`) ou webhook signé
- SasPay = seul prestataire de paiement (sandbox). Orange Money hors périmètre.
- Aucune donnée inventée présentée comme réelle (placeholders `—` / `[ ]`)
- Aucun secret Saspay dans le front

## Déploiement
Site statique, aucun build. Servir le dossier `coligo/` (Nginx/Apache/GitHub Pages).

## Supabase
- Migrations : `supabase/migrations/`
- Fonctions : `saspay-init`, `saspay-verify`, `saspay-webhook`, `coligo-finance-config`, `coligo-finance-report`
- Secrets serveur à définir : `SASPAY_SECRET_KEY`, `SASPAY_WEBHOOK_SECRET`, `SASPAY_API_BASE`, `PUBLIC_SITE_URL`, `COLIGO_ADMIN_CONFIG_TOKEN`
- Détails : `supabase/README_SASPAy.md`
