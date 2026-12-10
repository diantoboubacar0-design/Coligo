# ColiGo

Prototype web statique ColiGo (marketplace + espaces dÃ©diÃ©s + parcours paiement Saspay sandbox) basÃ© sur les aperÃ§us Phase 1D.

## Contenu
- `index.html` : accueil public (marketplace, livraison nÃ©gociÃ©e, espaces, confiance)
- `boutiques/index.html` : vitrine liste boutiques
- `restaurants/index.html` : vitrine liste restaurants
- `client/index.html` : espace client (demandes, nÃ©gociation, suivi, paiement)
- `livreur/index.html` : espace livreur (missions, contre-propositions, revenus)
- `entreprise/index.html` : espace entreprise (expÃ©ditions centralisÃ©es)
- `espace-boutique/index.html` : gestion boutique
- `espace-restaurant/index.html` : gestion restaurant
- `admin/index.html` : administration (vÃ©rifications, utilisateurs, finance, audit, paiements)
- `paiement/` : parcours paiement Saspay sandbox + retours
- `assets/` : styles et scripts front
- `supabase/` : migrations et Edge Functions (Saspay + finance)

## Principes respectÃ©s
- Prix livraison = **Proposition â€” nÃ©gociable**, accord explicite des deux cÃ´tÃ©s
- Commission ColiGo sur les **frais de livraison uniquement**, configurable et auditÃ©e
- RÃ©partition des frais Saspay client/commerÃ§ant configurable (client + commerÃ§ant = 100 %)
- Aucune surcharge client inventÃ©e : les frais Saspay sont lus cÃ´tÃ© serveur, sinon `unknown_pending_saspay`
- Statut payÃ© uniquement aprÃ¨s vÃ©rification serveur (`SUCCESS`) ou webhook signÃ©
- SasPay = seul prestataire de paiement (sandbox). Orange Money hors périmètre.
- Aucune donnÃ©e inventÃ©e prÃ©sentÃ©e comme rÃ©elle (placeholders `â€”` / `[ ]`)
- Aucun secret Saspay dans le front

## DÃ©ploiement
Site statique, aucun build. Servir le dossier `coligo/` (Nginx/Apache/GitHub Pages).

## Supabase
- Migrations : `supabase/migrations/`
- Fonctions : `saspay-init`, `saspay-verify`, `saspay-webhook`, `coligo-finance-config`, `coligo-finance-report`
- Secrets serveur Ã  dÃ©finir : `SASPAY_SECRET_KEY`, `SASPAY_WEBHOOK_SECRET`, `SASPAY_API_BASE`, `PUBLIC_SITE_URL`, `COLIGO_ADMIN_CONFIG_TOKEN`
- DÃ©tails : `supabase/README_SASPAy.md`
