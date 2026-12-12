# ColiGo AI — mise en place et fonctionnement

## État initial

Le dépôt dispose déjà d'un workflow GitHub Actions nommé **OpenCode ColiGo** dans `.github/workflows/opencode.yml`. Il peut lancer OpenCode lorsqu'un commentaire du propriétaire contenant `/oc` ou `/opencode` est ajouté à une Pull Request. Le workflow actuel utilise le modèle Hugging Face `zai-org/GLM-4.6` et attend un secret de dépôt `HF_TOKEN` ou `HUGGINGFACE_TOKEN`.

Cette automatisation existante est un point de départ; elle ne signifie pas que l'agent est opérationnel tant que le secret requis n'est pas configuré et qu'un essai contrôlé n'a pas réussi.

## Ce que cette première étape ajoute

- `AGENTS.md` : règles communes pour tout agent qui travaille dans le dépôt.
- `.github/agents/coligo-ai.md` : profil spécialisé « ColiGo AI » pour guider l'agent.
- Ce document : architecture, activation et limites connues.

Aucun secret, jeton, accès Supabase ou paiement réel n'est ajouté ou modifié par cette étape.

## Activer et tester le workflow existant

1. Ouvrir **Settings → Secrets and variables → Actions** du dépôt.
2. Vérifier si le secret `HF_TOKEN` ou `HUGGINGFACE_TOKEN` existe. Ne jamais coller sa valeur dans une issue, un fichier ou une conversation.
3. Vérifier que le compte Hugging Face autorise l'accès au modèle configuré dans le workflow.
4. Créer une Pull Request de test sans changement métier sensible.
5. Ajouter le commentaire `/oc` avec le compte propriétaire du dépôt.
6. Contrôler l'exécution dans l'onglet **Actions**, les permissions effectives et le résultat de l'agent.
7. Si le fournisseur ou le modèle ne fonctionne pas, arrêter et examiner les logs expurgés avant de changer de fournisseur ou d'ajouter un coût.

## Garde-fous de publication

- L'agent travaille sur une branche et soumet une Pull Request.
- La fusion vers `main` reste une décision humaine.
- Le déploiement GitHub Pages existant ne doit être déclenché qu'après fusion approuvée.
- Les migrations Supabase distantes et les opérations SasPay réelles restent manuelles et séparées.
- Les tests doivent utiliser des mocks et des données fictives; aucun secret de production n'est nécessaire pour la CI.

## Évolutions possibles après validation

1. Ajouter des tests de sécurité et de qualité ciblés au workflow CI existant.
2. Ajouter un déclenchement planifié de diagnostics en lecture seule.
3. Ajouter un tableau de bord de rapports (tests, alertes, PR ouvertes).
4. Envisager une interface de commande uniquement après choix et validation du fournisseur IA, des coûts, des permissions et de l'hébergement.

## Limites

GitHub Actions n'est pas un agent qui travaille en permanence : les exécutions ont lieu sur des événements ou des déclenchements planifiés. La disponibilité, les limites et les coûts du modèle externe dépendent du fournisseur. Cette étape n'installe pas un agent autonome en continu et n'autorise aucune publication automatique.
