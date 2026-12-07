# QueueDay

Automated daily YouTube subscription playlist builder, local queue manager, and archive mover with Firebase Auth & Firestore persistence.

## Features

- **Local Queues (0 API Quota) & YouTube Playlists**: Manage daily feeds locally with zero quota or sync directly with YouTube.
- **Notification Bell Channels**: Curate daily feeds exclusively from selected Notification Bell channels.
- **Pin & Organize**: Pin favorite playlists to keep them at the top, move watched videos between Local and YouTube playlists, and delete empty or full playlists.
- **1-Button YouTube Sync with Cost Confirmation**: Imports playlists immediately when empty, or previews exact changes and estimated YouTube API units before applying.
- **Firebase Persistence**: Saves settings, pinned playlists, local queues, and cached YouTube playlists in Cloud Firestore across refreshes and deployments.

## Prerequisites

- **Node.js >= 22.12.0** (uses native TypeScript execution for `node server.ts`)
- Firebase project configured in `firebase-applet-config.json` with Firestore rules (`firestore.rules`) deployed

## Local Development

```bash
npm install
npm run dev
```

App listens on `http://localhost:3000`.

## Production Build & Start

```bash
npm install
npm run build
NODE_ENV=production npm start
```

Health check endpoint: `GET /api/health`

## GitHub & Web Deployment Checklist

### 1. Push to GitHub

```bash
git init
git add .
git commit -m "Initial QueueDay web deploy setup"
git branch -M main
git remote add origin https://github.com/<your-username>/<your-repo>.git
git push -u origin main
```

### 2. Deploy the Full-Stack App

Because QueueDay includes both the React SPA and the Express backend (`server.ts`), deploy it as a Node/Docker web service on **Render**, **Railway**, **Fly.io**, or **Google Cloud Run**:

- **Build command:** `npm install && npm run build`
- **Start command:** `NODE_ENV=production npm start` (or use the included `Dockerfile`)
- **Environment variables:**
  - `NODE_ENV=production`
  - `PORT=3000` (or platform-injected `PORT`)

### 3. Allow Your Deployed Domain in Firebase & Google OAuth

After deploying, Google Sign-In (`signInWithPopup`) will only work on your live URL once you whitelist the domain:

1. **Firebase Console** → **Authentication** → **Settings** → **Authorized domains** → Add your deployed hostname (e.g., `your-app.onrender.com`).
2. **Google Cloud Console** → **APIs & Services** → **Credentials** → open your OAuth 2.0 Client ID (`oAuthClientId` in `firebase-applet-config.json`) → add `https://<your-deployed-domain>` to **Authorized JavaScript origins**.

### 4. Deploy Firestore Security Rules (if modified)

```bash
npx eslint firestore.rules
firebase deploy --only firestore:rules
```
