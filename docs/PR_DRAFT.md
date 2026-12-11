# Draft PR (local) — coligo/sync-phase2-finalize -> main

## Titre proposé
Finalize Phase 2 marketplace flows + SasPay sandbox hardening + local safety checks

## Résumé
- Corrige le catalogue client pour correspondre au schéma Phase 2 réel (établissements/produits/commandes).
- Conserve le modèle validé: Boutique/Restaurant = types métier, rôle serveur `commerce` uniquement.
- Renforce la préparation synchro: exclusion locale des fichiers sensibles/temp (`docs/ETAT_AVANCEMENT.md`, `_tmp_compte.mjs`, `.temp`).
- Ajoute des checks locaux automatisés (statiques, flux, SQL/migrations, sécurité publication).

## Inclus
- Fix client marketplace (colonnes réelles, total calculé depuis champs réels).
- Tests locaux: `tests/static-checks.py`, `tests/flow-checks.py`, `tests/sql-checks.py`, `tests/publish-safety-checks.py`, `tests/run-all.py`.
- Gabarit PR `.github/PULL_REQUEST_TEMPLATE.md`.

## Non inclus / volontairement exclu
- `assets/config.js` (config sandbox existante, à décision de publication séparée).
- `docs/ETAT_AVANCEMENT.md` (journal interne, contient identifiants opérationnels).
- Aucun secret, aucune donnée personnelle, aucun `.env`.

## Tests exécutés (local)
- `python tests/run-all.py` => FAILED=0

## Validations externes requises
- Auth GitHub distante (création branche distante/PR) — aucun token/PAT disponible ici.
- Session navigateur: envoi demande rôle commerce (compte marchand confirmé) + approbation admin AAL2.
- E2E navigateur réel: marchand/client/commande/stock.
- E2E SasPay sandbox réel: init/verify SUCCESS-FAILED-CANCELLED + webhook signé répété.

## Sécurité
- Sandbox Supabase uniquement (ref projet non inclus dans la PR).
- Aucun paiement réel, aucun retrait réel.
- Aucune migration destructive, aucun reset.
