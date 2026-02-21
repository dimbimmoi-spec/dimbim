# Dimbim

App web de **messagerie en temps réel**, **contacts**, et **appels WebRTC** via **email et/ou téléphone**.

## Ce qui est terminé
- Création de compte en saisissant nom + email et/ou numéro.
- Ajout/suppression de contacts (stockés en `localStorage`).
- Envoi de messages en direct.
- Appels audio/vidéo avec signalisation WebRTC (offer/answer/ICE/end).
- Affichage de présence (nombre d'utilisateurs connectés).

## Démarrer
```bash
npm start
```
Puis ouvre `http://localhost:3000` dans 2 navigateurs/onglets avec 2 identifiants différents.

## Tech
- Backend: Node.js natif (`http`) + API JSON + SSE.
- Frontend: HTML/CSS/JS natif.
- Zéro dépendance npm requise.
