# QueueDay

Automated daily YouTube subscription playlist builder, local queue manager, and archive mover with Firebase Auth & Firestore persistence.

## Features

- **Local Queues (0 API Quota) & YouTube Playlists**: Manage daily feeds locally with zero quota or sync directly with YouTube.
- **Notification Bell Channels**: Curate daily feeds exclusively from selected Notification Bell channels.
- **Pin & Organize**: Pin favorite playlists to keep them at the top, move watched videos between Local and YouTube playlists, and delete empty or full playlists.
- **1-Button YouTube Sync with Cost Confirmation**: Imports playlists immediately when empty, or previews exact changes and estimated YouTube API units before applying.
- **Firebase Persistence**: Saves settings, pinned playlists, local queues, and cached YouTube playlists in Cloud Firestore across refreshes and deployments.

## Prerequisites

- **Node.js >= 22.12.0** (Node.js 24 recommended)
- Firebase project configured in `firebase-applet-config.json` with Firestore rules (`firestore.rules`) deployed

## Local Development

```bash
npm install
npm run dev
```

App listens on `http://localhost:3000`.

## Option A: Automatic GitHub Pages Web Deploy (Included in GitHub Actions)

QueueDay automatically falls back to browser-direct YouTube Data API v3 + Firebase Firestore when served from static hosting like GitHub Pages.

1. Push your repository to GitHub (`main` or `master` branch):

```bash
git init
git add .
git commit -m "Deploy QueueDay"
git branch -M main
git remote add origin https://github.com/<your-username>/<your-repo>.git
git push -u origin main
```

2. In your GitHub repository, go to **Settings → Pages → Build and deployment → Source** and select **GitHub Actions**.
3. Re-run (or push to) the workflow — GitHub Actions will build `dist/` and publish your live site URL under **Actions → deploy → github-pages**.
4. Whitelist your GitHub Pages domain (`<your-username>.github.io`) in Firebase & Google OAuth (see below).

## Option B: Full-Stack Node / Docker Web Hosting (Render, Railway, Fly.io, Cloud Run)

Running the full Express + Vite server (`server.ts`) enables server-side RSS zero-quota upload scanning and scheduled runs:

- **Build command:** `npm install && npm run build`
- **Start command:** `NODE_ENV=production npm start` (or deploy with the included `Dockerfile`)
- **Health check:** `GET /api/health`

## Required Post-Deploy Step: Allow Your Domain for Google Sign-In

Google Sign-In (`signInWithPopup`) only works on authorized domains:

1. **Firebase Console** → **Authentication** → **Settings** → **Authorized domains** → add your live hostname (for GitHub Pages: `<your-username>.github.io`).
2. **Google Cloud Console** → **APIs & Services** → **Credentials** → open the OAuth 2.0 Client ID (`oAuthClientId` in `firebase-applet-config.json`) → add `https://<your-username>.github.io` (or your custom `https://...` domain) to **Authorized JavaScript origins**.

## Deploy Firestore Security Rules (if modified)

```bash
npx eslint firestore.rules
firebase deploy --only firestore:rules
```
