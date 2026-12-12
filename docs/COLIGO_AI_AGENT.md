# ColiGo AI — mise en place et fonctionnement

## Fournisseur IA configuré

Le workflow GitHub Actions `.github/workflows/opencode.yml` lance OpenCode lorsqu'un commentaire du propriétaire contenant `/oc` ou `/opencode` est ajouté à une Pull Request.

Le fournisseur proposé est **Google Gemini API**, modèle `google/gemini-2.5-flash`, avec le secret GitHub Actions `GEMINI_API_KEY`.

Le niveau gratuit Gemini API annonce des jetons d'entrée et de sortie gratuits pour les modèles admissibles, avec des quotas et limites qui peuvent évoluer. L'accès gratuit n'est pas garanti pour chaque compte ou projet Google. Sur le niveau gratuit, Google indique que le contenu transmis peut être utilisé pour améliorer ses produits. Ne pas envoyer de secrets, données personnelles réelles, clés Supabase, identifiants SasPay ou données clients à l'agent.

Référence tarifaire officielle : https://ai.google.dev/gemini-api/docs/pricing
Référence OpenCode fournisseurs : https://opencode.ai/docs/providers/

## Configuration requise par le propriétaire

1. Ouvrir Google AI Studio : https://aistudio.google.com/app/apikey
2. Créer une clé API Gemini sur un projet éligible au niveau gratuit.
3. Dans GitHub, ouvrir **Settings → Secrets and variables → Actions → New repository secret**.
4. Nom exact : `GEMINI_API_KEY`.
5. Coller la clé uniquement dans le champ secret GitHub, puis enregistrer. Ne jamais la transmettre dans un commentaire, une issue, un commit ou une conversation.
6. Lancer un test contrôlé sur une PR temporaire avec un commentaire commençant par `/oc`.
7. Vérifier Actions et le commentaire de réponse. Si Google affiche un quota dépassé, accès refusé ou demande de facturation, arrêter : ne pas activer de facturation sans décision explicite.

## Sécurité et publication

- Le déclenchement reste limité au propriétaire du dépôt et aux commentaires sur Pull Requests.
- L'agent travaille dans le cadre d'une PR; la fusion vers `main` reste une décision humaine.
- Aucun secret n'est stocké dans les fichiers du dépôt.
- Les migrations Supabase distantes et opérations SasPay réelles restent manuelles et séparées.
- Les tests utilisent des mocks et des données fictives.
- Ne jamais autoriser une publication automatique.

## Limites

GitHub Actions n'est pas un agent qui travaille en permanence : les exécutions ont lieu sur des événements. Le niveau gratuit Gemini est soumis à des quotas, à l'éligibilité du projet et aux conditions de Google, susceptibles de changer. L'utilisation du niveau gratuit implique le traitement des contenus selon les conditions gratuites de Google. Cette automatisation ne constitue pas une garantie de disponibilité ni une autorisation de partager des informations sensibles.
