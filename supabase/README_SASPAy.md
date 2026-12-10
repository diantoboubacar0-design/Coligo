# ColiGo - Intégration Saspay (préparée, NON déployée)

**Pays:** Burkina Faso (`BF`) — **Devise:** `XOF` (FCFA)
**Moyens:** Mobile Money et carte bancaire (selon moyens réellement activés sur le compte Saspay).
**Règle métier:** une commande n'est marquée **payée** qu'après **vérification serveur** auprès de Saspay (`GET /payments/{payment_id}/verify/`) ou réception + validation d'un **webhook authentique** puis re-vérification serveur. **Jamais** sur simple retour navigateur.

## Sources officielles Saspay utilisées (docs.saspay.me)
- Intro/Auth/Base URL (live `https://api.saspay.me/api/v1`, sandbox `https://sandbox-api.saspay.me/api/v1`, Bearer `sk_...`) : https://docs.saspay.me/api-reference/introduction
- Paiements (cycle PENDING/SUCCESS/FAILED) : https://docs.saspay.me/api-reference/payments
- Créer checkout session `POST /checkout-sessions/` (champs `amount` string, `currency`, `country`, `customer_*`, `return_url`, `metadata`) : OpenAPI `/checkout-sessions/`
- Statut checkout `GET /checkout-sessions/{id}/status/`
- Vérification réelle `GET /payments/{payment_id}/verify/` (source de vérité)
- Webhooks (signature `HMAC-SHA256` hex de `"{timestamp}.{raw_body}"`, headers `X-Webhook-Signature/Timestamp/Event`, comparaison temps constant, tolérance anti-rejeu) : https://docs.saspay.me/api-reference/webhooks
- Formats BF/XOF (canaux Saspay, pas une intégration Orange Money ColiGo) : `orange_bf`, `moov_bf` (+226) : https://docs.saspay.me/api-reference/reference/formats

> Aucun endpoint inventé : uniquement les routes ci-dessus.

## Ce qui est préparé (local)
- `supabase/migrations/20260507_coligo_saspay.sql` : tables `coligo_payment_orders` + `coligo_payment_events` (idempotence, RLS sans policy publique).
- `supabase/functions/saspay-init/index.ts` : initie le checkout Saspay, stocke la commande locale, renvoie `checkout_url`. Idempotence via `reference` + `Idempotency-Key`.
- `supabase/functions/saspay-verify/index.ts` : vérifie côté serveur (`checkout status` + `payments verify`), contrôle montant/devise, ne passe `paid` que si `transaction.status == SUCCESS`.
- `supabase/functions/saspay-webhook/index.ts` : vérifie signature HMAC-SHA256 + timestamp, idempotence par `event_key`, puis re-vérifie le statut via `payments verify` avant mise à jour.
- Front: `paiement/index.html`, `paiement/retour.html`, `paiement/succes.html`, `paiement/echec.html`, `paiement/annulation.html`, `assets/payment.js`, `assets/config.js`.

## Déploiement (quand tu l'autorises) — Supabase Edge Functions
Prérequis: projet Supabase existant + Supabase CLI.
```bash
supabase link --project-ref <ref>
supabase db push   # ou appliquer la migration SQL
supabase functions deploy saspay-init
supabase functions deploy saspay-verify
supabase functions deploy saspay-webhook
supabase secrets set \
  SASPAY_SECRET_KEY=<NOUVELLE_CLE_SECRETE_NON_EXPOSEE> \
  SASPAY_WEBHOOK_SECRET=<SECRET_WEBHOOK_SASPay> \
  SASPAY_API_BASE=https://api.saspay.me/api/v1 \
  SUPABASE_URL=https://<ref>.supabase.co \
  SUPABASE_SERVICE_ROLE_KEY=<service_role> \
  PUBLIC_SITE_URL=https://<ton-site-coligo>
```
Puis renseigner `coligo/assets/config.js` avec `SUPABASE_URL` + clé publique/anon (jamais la clé Saspay).

## Webhook Saspay (dashboard Saspay)
- URL: `https://<ref>.supabase.co/functions/v1/saspay-webhook`
- Events: `transaction.success`, `transaction.failed`, `transaction.cancelled` (min.)
- Copier le `signing_secret` au moment de la création (affiché une seule fois) => `SASPAY_WEBHOOK_SECRET`.

## Sécurité / points clés
- **La clé `sk_live_...` précédemment exposée doit être révoquée et ne plus être utilisée.** Créer une nouvelle clé.
- Clé Saspay uniquement en secret serveur (Edge Function). Jamais dans `assets/`, jamais dans le navigateur.
- Idempotence: `reference` commande + `Idempotency-Key` côté Saspay + `event_key` unique webhook.
- Re-vérification serveur obligatoire avant `paid`; contrôle montant/devise XOF.
- Aucun déploiement / aucun paiement réel effectué par cet assistant.
