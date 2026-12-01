# Roadmap SaaS

Le starter public fournit le socle commun et embarque `main-app`, `nav-links` et
`notes`. Enterprise y ajoute ses modules privés et sa configuration. L’onboarding, la facturation et l’API du starter
suivent cette même roadmap. Voir [la configuration des plugins](packages/config/plugins.config.ts).

`[x]` indique du code disponible dans l’édition ou le plugin nommé. `[~]` indique une couverture partielle. `[ ]` indique une fonctionnalité à construire. Les plugins séparés doivent être ajoutés à la configuration du déploiement pour être actifs.

## 🎯 Objectifs Principaux

Transformer le template actuel en une solution SaaS complète avec :
- Monétisation intégrée
- Gestion multi-utilisateurs et organisations
- Sécurité avancée
- Évolutivité et performance
- Expérience utilisateur professionnelle

## 📋 Fonctionnalités SaaS Essentielles

### 1. 🔐 Système d'Authentification et Autorisation Complet

- [x] Authentification multi-facteurs (MFA) avec TOTP
- [x] OAuth 2.0 / OpenID Connect (Google, GitHub, Microsoft, etc.)
- [x] RBAC (Role-Based Access Control) avec rôles personnalisables
- [x] Gestion des permissions fines (par ressource)
- [x] Invitations d'équipe avec liens sécurisés
- [x] SSO (Single Sign-On), édition Enterprise
- [~] Récupération de compte avancée
- [~] Vérification d'email et téléphone

### 2. 💰 Facturation et Abonnements

- [x] Système de plans (Free, Pro, Enterprise, Custom)
- [x] Intégration Stripe complet (Payment Intents, Subscriptions)
- [~] Intégration lemonsqueezy complet (Payment Intents, Subscriptions)
- [~] Factures PDF générées automatiquement
- [~] Reçus et historique de paiements accessibles depuis la page de facturation via le portail du prestataire. Historique natif à évaluer.
- [x] Gestion des essais gratuits (7/14/30 jours)
- [x] Mises à niveau/downgrade de plans
- [~] Proration des paiements
- [x] Coupons et promotions
- [x] Webhooks pour les événements de paiement
- [~] Les webhooks reçoivent les échecs de paiement. La récupération et les relances dépendent du prestataire.
- [ ] Taxes automatiques (TVA, etc.)

### 3. 🏢 Gestion des Organisations/Espaces de Travail

- [x] Multi-tenancy avec isolation complète des données
- [x] Switching entre espaces de travail
- [x] Rôles au niveau organisation (Owner, Admin, Member, Viewer)
- [x] Limites et quotas par organisation
- [ ] Domaine personnalisé par organisation
- [ ] Branding personnalisé (logo, couleurs)
- [ ] Transfer de propriété
- [ ] Fusion et scission d'organisations

### 4. 🤝 Fonctionnalités de Collaboration

Le partage, les commentaires et les mentions sont disponibles dans le plugin séparé `collab`. La réservation est disponible dans `calendar`.

- [x] Partage de ressources entre utilisateurs/organisations
- [x] Commentaires et mentions (@utilisateur)
- [x] Agenda multi-tenant + page publique de réservation (type Calendly)
- [x] Activité et historique des changements (audit trail)
- [ ] Notifications en temps réel (WebSockets)
- [x] Système de mentions et tags
- [ ] Workflows d'approbation
- [ ] Versioning des ressources
- [ ] Comparaison de versions

### 5. 🔌 API Publique et Marketplace

- [~] Jetons d’intégration pour les plugins qui déclarent des types de jeton. Accès limité aux routes et portées déclarées.
- [~] Guide [API du starter public](docs/public-api.md) et référence [API.md](docs/API.md). Premier [contrat OpenAPI](docs/public-api.openapi.yaml) disponible. Interface interactive et couverture complète à préparer.
- [~] Rate limiting et quotas API
- [x] Webhooks sortants disponibles via le plugin `webhooks` séparé, configuré dans l’édition privée.
- [~] SDK de plugins dans `packages/plugins-core` et `packages/shared`. SDK clients REST à faire.
- [~] Marketplace d’intégrations. Paquets SDK et essai Analytics vérifiés localement. Publication et distribution hébergées à faire.
- [~] Sessions pour l’API du starter. Jetons Bearer limités aux intégrations déclarées. OAuth de connexion disponible.
- [~] Versioning d'API
- [ ] Dépréciations progressives

### 6. 📊 Analytique et Reporting

Les fonctions de cette section sont implémentées dans le plugin séparé `analytics`.

- [x] Tableau de bord d'utilisation (MAU, DAU)
- [x] Metrics clés (MRR, ARR, Churn Rate)
- [x] Export de données (CSV, Excel, PDF)
- [ ] Intégration avec Segment/Mixpanel
- [x] Rapports personnalisables
- [x] Alertes et seuils
- [x] Data visualization avancée
- [x] Cohort analysis
- [x] Funnel analysis

### 7. 🛡️ Sécurité Avancée

- [x] Événements d’audit dans le starter. Persistance et export avancés dans l’édition Enterprise.
- [~] Gestion des appareils et sessions
- [~] Politiques de mot de passe avancées
- [~] Détection des activités suspectes
- [~] IP whitelisting/blacklisting
- [ ] Geo-restrictions
- [x] Security headers (CSP, HSTS)
- [ ] Scan de vulnérabilités régulier
- [x] Chiffrement des données au repos en édition Enterprise.

### 8. 🌍 Internationalisation et Localisation

- [x] Support multi-langues (i18n)
- [x] Packs EN/FR pour plugins (main-app, forms, support, wiki, webhooks, experiments, etc.)
- [~] Support multi-devises
- [~] Fuseaux horaires
- [~] Formats de date/heure locaux
- [ ] Traduction automatique (optionnelle)
- [x] Détection automatique de langue
- [x] Contenu localisé

### 9. 🎛️ Gestion des Fonctionnalités (Feature Flags)

- [x] Activation/désactivation de fonctionnalités
- [x] Catalogue unifié des features (core/main-app/plugins) + gestion admin des tiers/features/quotas
- [x] A/B testing framework (via plugin `experiments`)
- [ ] Déploiement progressif (canary releases)
- [x] Feature flags par utilisateur/organisation
- [ ] Analytics des feature flags
- [x] Gestion des dépendances entre features

### 10. 🆘 Support Client Intégré

- [x] Système de tickets avec priorités
- [ ] Chat en direct (intégration ou custom)
- [ ] Centre d'aide et documentation
- [ ] Base de connaissances
- [ ] FAQ dynamique
- [x] Système de feedback
- [x] Enquêtes de satisfaction
- [ ] Knowledge base search

## 🏗️ Améliorations d'Architecture

### 1. 🔧 Microservices Optionnels

- [ ] Séparation des services critiques (auth, billing, etc.)
- [ ] Communication via events (Kafka, RabbitMQ)
- [ ] Service discovery
- [ ] Circuit breakers
- [~] Health checks avancés

### 2. ⚡ Cache Avancé

- [ ] Redis pour le caching des requêtes fréquentes
- [ ] Cache des données utilisateur
- [ ] Cache des résultats de recherche
- [ ] Cache des configurations
- [ ] Stratégies de cache (TTL, LRU)
- [ ] Cache warming
- [ ] Cache invalidation intelligente

### 3. 🔍 Recherche Avancée

- [ ] Intégration avec Elasticsearch
- [ ] Recherche full-text avancée
- [ ] Filtres et facettes
- [ ] Autocomplétion
- [ ] Recherche sémantique
- [ ] Synonymes et corrections

### 4. 🚀 Files d’Attente et Workers

Ces fonctions sont disponibles dans le plugin séparé `workers`.

- [x] Traitement asynchrone des tâches longues
- [x] Retry mechanisms
- [x] Dead letter queues
- [x] Monitoring des jobs
- [x] Priorisation des tâches

### 5. 📦 CDN et Optimisation des Assets

- [x] Upload et gestion des fichiers dans le plugin séparé `files`.
- [~] Optimisation des images (resizing, compression)
- [ ] CDN integration (Cloudflare, AWS CloudFront)
- [ ] Asset versioning
- [~] Lazy loading
- [ ] Preloading stratégique

## Ordre de réalisation

1. **Onboarding.** L’inscription depuis une invitation transmet le jeton et sélectionne l’espace rejoint. Poursuivre les essais de bout en bout avec la vérification d’adresse.
2. **Facturation.** Rendre l’historique, les reçus et la récupération après échec accessibles dans le portail de facturation. Évaluer les relances propres au starter après vérification des parcours chez les prestataires.
3. **API publique.** Documenter les routes exposées, les mécanismes d’authentification, les portées et le contexte d’organisation.
4. **Évolutivité.** Reporter Redis, le découpage en microservices et la recherche avancée jusqu’à un besoin mesuré.

## 📝 Notes Techniques

- Maintenir la cohérence des types TypeScript entre frontend et backend
- Documenter toutes les nouvelles fonctionnalités
- Ajouter des tests unitaires et d'intégration pour chaque feature
- Considérer les implications de performance pour chaque ajout
- Planifier les migrations de base de données nécessaires
- Évaluer l'impact sur l'expérience utilisateur existante

## 🔗 Ressources Utiles

- [Stripe Documentation](https://stripe.com/docs)
- [AdonisJS Advanced Auth](https://docs.adonisjs.com/guides/auth)
- [Multi-tenancy Patterns](https://martinfowler.com/articles/saaS-tenancy/)
- [Feature Flags Best Practices](https://featureflags.io/best-practices/)
- [SaaS Metrics Guide](https://www.saasmetrics.com/)

---

## Fonctionnalités dans l’édition Enterprise privée

Ces fonctionnalités sont maintenues dans le dépôt Enterprise privé.

- [x] **Encrypted Vaults (E2EE)** - Client-side encryption avec recovery keys
- [x] **Encrypted Backups** - Backup/restore chiffrés avec support BYOK
- [x] **BYOK (Bring Your Own Key)** - AWS KMS
- [x] **At-Rest Encryption** - Chiffrement des données au repos avec rotation des clés
- [x] **Audit Sink Forwarding** - Export vers S3, Splunk, Datadog avec retry mechanism
- [x] **RBAC Extensions (Rule Packs)** - Règles d'autorisation dynamiques par tenant
- [x] **DLP (Data Loss Prevention)** - Redaction schema-aware des réponses API
- [x] **Enterprise Module System** - Système de feature flags avec dépendances et modes (toConf/plugAndPlay)

---

*Ce document sera mis à jour au fur et à mesure de l'avancement du projet.*
