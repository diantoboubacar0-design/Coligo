# Rapport sécurité & finalisation (branche coligo/sync-phase2-finalize)

## Corrections effectuées
- **RLS commandes (critique)**: migration 20261208182000_harden_orders_rls.sql supprime les policies d'écriture client sur orders, order_items, order_status_history (écritures via RPC/service_role uniquement). Les politiques insert/update cart_items restent bloquées (with check false); suppression panier conservée (scopée propriétaire).
- **SasPay sandbox strict**: saspay-init/verify/webhook valident SASPAY_API_BASE via 
ew URL() + HTTPS + hôte exact sandbox-api.saspay.me + chemin /api/v1 (pas de includes() permissif). Garde-fous sandbox/sk_test conservés. Signature HMAC, anti-rejeu, idempotence, montant/devise XOF, vérification serveur conservés.
- **Négociation livraison (backend)**: migration 20261208184000_delivery_negotiation_and_order_expiry.sql ajoute delivery_requests/delivery_request_offers + RPC delivery_create_request, delivery_driver_counter_offer, delivery_client_counter_offer, delivery_accept_offer (accord mutuel requis, montant verrouillé, ordre mis à jour, pas de tarif fixe). Commission par défaut 20% sur frais livraison uniquement, configurable admin (coligo_finance_config), non codée en dur dans le calcul.
- **Expiration commandes en attente**: RPC expire_stale_pending_orders(p_older_than_minutes default 30) (admin/service_role), idempotente, marque payment_failed + historise + libère stock réservé via elease_order_stock (idempotent). **Aucune tâche planifiée distante activée.**
- **Inscriptions/comptes**: vérifié — demande rôle commerce avec equested_establishment_kind (outique/estaurant) distinct; confirmation e-mail requise; pas de SMS.

## Tests ajoutés/exécutés
- 	ests/security-checks.py (nouveau): RLS finale sans write client sur orders/order_items/order_status_history, cart_items insert/update bloqués, totaux/statuts calculés serveur, transitions strictes, libération stock idempotente, validation URL SasPay stricte, pas d'écritures directes client sur commandes.
- 	ests/payment-authz-checks.mjs: cas ssertSandboxSaspayApiBase (sandbox OK, prod/http/spoof/path/port/creds refusés).
- 	ests/sql-checks.py + 	ests/run-all.py: nouveaux contrôles/migrations inclus.
- **Résultat local**: python tests/run-all.py => FAILED=0 (static/flow/sql/publish-safety/security + payment-authz + saspay_test).

## Validation non effectuée (accès/autorisation requis)
- Push GitHub / PR distante: dépend de l'auth Git distante.
- Migrations Supabase distant / déploiement Edge Functions / webhook réel: **non faits** (interdit sans autorisation).
- E2E navigateur réel (rôle commerce + approbation admin AAL2, parcours marchand/client/commande/stock).
- E2E SasPay sandbox réel (init/verify SUCCESS-FAILED-CANCELLED + webhook signé répété).
- Paiements réels / production: **non faits**.

## Reste à faire / limites
- UI négociation livraison côté client/livreur encore minimale (backend/RPC prêts; écrans à brancher).
- Messagerie/notifications redirigées/GPS fraîcheur livreur privé/preuves livraison/horaires restaurant/retraits: non finalisés de bout en bout; nécessitent conception UI+RPC supplémentaire sans données inventées.
- expire_stale_pending_orders à appeler manuellement/admin (ou scheduler autorisé plus tard) — pas de cron distant créé.
- ssets/config.js contient la config sandbox publique; décision de publication séparée (inchangé).
