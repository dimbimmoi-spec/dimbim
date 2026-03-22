# Dimbim

App web de messagerie temps réel + appels WebRTC via email/téléphone, avec **persistance des données** et **connexion sécurisée**.

## Ce qui est ajouté
- Persistance disque dans `data/store.json` (utilisateurs, contacts, messages).
- Authentification sécurisée: mot de passe hashé PBKDF2 + session token.
- Contacts stockés côté serveur (plus de perte au refresh/changement de navigateur).
- Historique des messages récupérable par cible.
- Présence temps réel + signalisation d'appel via SSE.

## Démarrer
```bash
npm start
```
Puis ouvre `http://localhost:3000`.

## Important sécurité
- Le hash du mot de passe est stocké (jamais le mot de passe brut).
- Pour une sécurité réseau complète en production, déployer derrière HTTPS/TLS (Nginx/Caddy/Cloudflare, etc.).
